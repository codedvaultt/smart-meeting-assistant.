import json
import os
import asyncio
from contextlib import suppress
from pathlib import Path
from typing import List, Optional

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse
from openai import OpenAI
from pydantic import BaseModel
from starlette.websockets import WebSocketState

import pyaudio
import speechmatics
from speechmatics.models import ConnectionSettings, AudioSettings, TranscriptionConfig, ServerMessageType
from speechmatics.client import WebsocketClient

load_dotenv()

BASE_DIR = Path(__file__).resolve().parent
FRONTEND_DIR = BASE_DIR / "frontend"
FRONTEND_BUILD_DIR = FRONTEND_DIR / "dist"
OPENAI_API_KEY = os.getenv("OPENAI_API_KEY")
SPEECHMATICS_API_KEY = os.getenv("SPEECHMATICS_API_KEY")

app = FastAPI(title="Meeting Summarizer API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

if FRONTEND_BUILD_DIR.exists():
    # Serve built JS/CSS bundles from /assets (Vite's default path)
    app.mount(
        "/assets",
        StaticFiles(directory=str(FRONTEND_BUILD_DIR / "assets"), html=False),
        name="frontend-assets",
    )


class SummarizeRequest(BaseModel):
    transcript: str


class StopRequest(BaseModel):
    transcript: Optional[str] = None


class SummaryResponse(BaseModel):
    transcript: str
    summary: str
    action_items: List[str]


@app.get("/")
def root():
    """
    Serve the React app's index.html.
    """
    if not FRONTEND_BUILD_DIR.exists():
        raise HTTPException(status_code=500, detail="Frontend build not found.")
    index_path = FRONTEND_BUILD_DIR / "index.html"
    if not index_path.exists():
        raise HTTPException(status_code=500, detail="index.html not found in frontend build.")
    return FileResponse(index_path)


def generate_summary(transcript: str) -> dict:
    if not OPENAI_API_KEY:
        raise RuntimeError("Missing OPENAI_API_KEY in .env")

    client = OpenAI(api_key=OPENAI_API_KEY)

    system_prompt = (
        "You are a meeting assistant. Given a raw meeting transcript, "
        "produce a concise, executive-friendly summary plus structured lists "
        "of key points, action items, and decisions.\n\n"
        "Respond ONLY with valid JSON using this schema:\n"
        "{\n"
        '  \"summary\": string,          // high-level narrative summary\n'
        '  \"key_points\": string[],    // bullet-level key points\n'
        '  \"action_items\": string[],  // concrete follow-ups with owners/dates where possible\n'
        '  \"decisions\": string[]      // important decisions made\n'
        "}\n"
    )

    user_prompt = f"Transcript:\n{transcript}"

    completion = client.chat.completions.create(
        model="gpt-4o-mini",
        response_format={"type": "json_object"},
        messages=[
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ],
    )

    raw_content = completion.choices[0].message.content or "{}"
    try:
        parsed = json.loads(raw_content)
    except json.JSONDecodeError:
        parsed = {}

    base_summary = str(parsed.get("summary") or "").strip()
    key_points = [str(x).strip() for x in parsed.get("key_points", []) if str(x).strip()]
    action_items = [str(x).strip() for x in parsed.get("action_items", []) if str(x).strip()]
    decisions = [str(x).strip() for x in parsed.get("decisions", []) if str(x).strip()]

    # Build a rich summary text that explicitly includes key points and decisions
    sections: List[str] = []
    if base_summary:
        sections.append(base_summary)
    if key_points:
        kp_block = "Key points:\n" + "\n".join(f"- {kp}" for kp in key_points)
        sections.append(kp_block)
    if decisions:
        dec_block = "Decisions:\n" + "\n".join(f"- {d}" for d in decisions)
        sections.append(dec_block)

    summary_text = "\n\n".join(sections).strip() or "No summary generated."

    return {
        "summary": summary_text,
        "action_items": action_items,
        # Extra fields (not currently used by frontend but available to API consumers)
        "key_points": key_points,
        "decisions": decisions,
    }


@app.post("/start")
def start_recording():
    """
    Simple start hook for the frontend.

    In this implementation, the browser owns the live transcript and
    will send the final text to /stop or /api/summarize.
    """
    return {"status": "recording_started"}


@app.post("/stop", response_model=SummaryResponse)
def stop_recording(payload: StopRequest):
    """
    Stop hook that accepts the final transcript and returns
    both transcript and AI-generated summary JSON.
    """
    transcript = (payload.transcript or "").strip()
    if not transcript:
        raise HTTPException(status_code=400, detail="Transcript is required to stop recording.")

    try:
        result = generate_summary(transcript)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))

    return {
        "transcript": transcript,
        "summary": result.get("summary", ""),
        "action_items": result.get("action_items") or [],
    }


@app.post("/api/summarize")
def summarize(body: SummarizeRequest):
    """
    Backwards-compatible summarize endpoint.

    Accepts transcript text and returns summary + action_items JSON.
    """
    transcript = body.transcript.strip()
    if not transcript:
        raise HTTPException(status_code=400, detail="Transcript is required.")

    try:
        result = generate_summary(transcript)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))

    return result


@app.websocket("/ws/transcript")
async def ws_transcript(websocket: WebSocket):
    """
    WebSocket protocol:
      - client -> {"type":"start"}
      - client -> {"type":"stop"}
      - server -> {"type":"delta","text":"..."} (streamed transcript chunks)
      - server -> {"type":"final","transcript":"...","summary":"...","action_items":[...]} (on stop)
    """
    await websocket.accept()

    if not SPEECHMATICS_API_KEY:
        await websocket.send_json({"type": "error", "message": "Missing SPEECHMATICS_API_KEY in .env"})
        await websocket.close(code=1011)
        return

    transcription_task: Optional[asyncio.Task] = None
    loop = asyncio.get_running_loop()
    transcript_words: List[str] = []

    async def safe_send(payload: dict):
        # Avoid exceptions while the connection is closing.
        if websocket.client_state != WebSocketState.CONNECTED:
            return
        with suppress(Exception):
            await websocket.send_json(payload)

    def transcript_handler(msg):
        # Speechmatics callback: extract the newly added transcript content.
        results = msg.get("results", []) if isinstance(msg, dict) else []
        for result in results:
            alternatives = result.get("alternatives", []) if isinstance(result, dict) else []
            if not alternatives:
                continue
            word = alternatives[0].get("content", "") if isinstance(alternatives[0], dict) else ""
            if not word:
                continue

            transcript_words.append(word)
            delta_text = f"{word} "
            loop.call_soon_threadsafe(lambda: asyncio.create_task(safe_send({"type": "delta", "text": delta_text})))

    async def run_transcription():
        p = pyaudio.PyAudio()
        stream = p.open(
            format=pyaudio.paFloat32,
            channels=1,
            rate=44100,
            input=True,
            frames_per_buffer=1024,
        )

        conn_settings = ConnectionSettings(
            url="wss://eu.rt.speechmatics.com/v2",
            auth_token=SPEECHMATICS_API_KEY,
        )

        audio_settings = AudioSettings(
            encoding="pcm_f32le",
            sample_rate=44100,
            chunk_size=1024,
        )

        transcription_config = TranscriptionConfig(
            language="en",
            enable_partials=True,
        )

        client = WebsocketClient(conn_settings)
        client.add_event_handler(
            event_name=ServerMessageType.AddTranscript,
            event_handler=transcript_handler,
        )

        # Expose a read() method over the PyAudio stream.
        class MicWrapper:
            def read(self, chunk_size):
                return stream.read(chunk_size, exception_on_overflow=False)

        try:
            await client.run(MicWrapper(), transcription_config, audio_settings)
        finally:
            with suppress(Exception):
                stream.stop_stream()
            with suppress(Exception):
                stream.close()
            with suppress(Exception):
                p.terminate()

    try:
        while True:
            msg = await websocket.receive_json()
            msg_type = (msg.get("type") or "").strip().lower()

            if msg_type == "start":
                if transcription_task and not transcription_task.done():
                    await safe_send({"type": "info", "message": "Already recording."})
                    continue
                await safe_send({"type": "started"})
                transcription_task = asyncio.create_task(run_transcription())

            elif msg_type == "stop":
                if transcription_task and not transcription_task.done():
                    transcription_task.cancel()
                    with suppress(asyncio.CancelledError):
                        await transcription_task

                final_transcript = " ".join(transcript_words).strip()
                if not final_transcript:
                    await safe_send({"type": "final", "transcript": "", "summary": "", "action_items": []})
                    await websocket.close()
                    break

                result = generate_summary(final_transcript)
                await safe_send(
                    {
                        "type": "final",
                        "transcript": final_transcript,
                        "summary": result.get("summary", ""),
                        "action_items": result.get("action_items", []),
                    }
                )
                await websocket.close()
                break

            else:
                await safe_send({"type": "error", "message": "Unknown message type."})

    except WebSocketDisconnect:
        if transcription_task and not transcription_task.done():
            transcription_task.cancel()
    except Exception as exc:
        await safe_send({"type": "error", "message": str(exc)})
        with suppress(Exception):
            await websocket.close(code=1011)


if __name__ == "__main__":
    import uvicorn

    # Disable auto-reload to avoid browser "reload loop" during debugging.
    uvicorn.run("server:app", host="0.0.0.0", port=8000, reload=False)
