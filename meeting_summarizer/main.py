import os
import sys
import pyaudio
import asyncio
import traceback
from dotenv import load_dotenv

import warnings
warnings.filterwarnings("ignore", category=DeprecationWarning)

# Speechmatics
import speechmatics
from speechmatics.models import ConnectionSettings, AudioSettings, TranscriptionConfig, ServerMessageType
from speechmatics.client import WebsocketClient

# Gemini
from google import genai

load_dotenv()

SPEECHMATICS_API_KEY = os.getenv("SPEECHMATICS_API_KEY")
GEMINI_API_KEY = os.getenv("GEMINI_API_KEY")

if not SPEECHMATICS_API_KEY or not GEMINI_API_KEY:
    print("ERROR: Please set both SPEECHMATICS_API_KEY and GEMINI_API_KEY in the .env file.")
    sys.exit(1)

# PyAudio configurations
CHUNK_SIZE = 1024
FORMAT = pyaudio.paFloat32
CHANNELS = 1
RATE = 44100

full_transcript_words = []

def generate_summary(text):
    """Sends the accumulated transcript to Gemini 3.0 Flash for summarization."""
    print("\n--- Generating Meeting Summary (Gemini 3.0 Flash) ---")
    try:
        client = genai.Client(api_key=GEMINI_API_KEY)
        prompt = f"Please provide a concise and professional summary of the following real-time meeting transcription. Highlight any key action items or decisions:\n\n{text}"
        
        response = client.models.generate_content(
            model="gemini-3.0-flash",
            contents=prompt
        )
        print("\n================ MEETING SUMMARY ================")
        print(response.text)
        print("=================================================\n")
    except Exception as e:
        print(f"Failed to generate summary: {e}")
        traceback.print_exc()

async def main():
    p = pyaudio.PyAudio()
    stream = p.open(format=FORMAT,
                    channels=CHANNELS,
                    rate=RATE,
                    input=True,
                    frames_per_buffer=CHUNK_SIZE)
                    
    print("\n[Microphone initialized. Setting up Speechmatics...]")

    conn_settings = ConnectionSettings(
        url="wss://eu.rt.speechmatics.com/v2", # Changed to EU region per your input
        auth_token=SPEECHMATICS_API_KEY,
    )

    audio_settings = AudioSettings(
        encoding="pcm_f32le",
        sample_rate=RATE,
        chunk_size=CHUNK_SIZE,
    )

    transcription_config = TranscriptionConfig(
        language="en",
        enable_partials=True,
    )

    client = WebsocketClient(conn_settings)

    # Transcript handler callback
    def transcript_handler(msg):
        # We process 'AddTranscript' messages to capture finalized text words
        results = msg.get('results', [])
        for result in results:
            alternatives = result.get('alternatives', [])
            if alternatives:
                # We extract the content from the best alternative
                word = alternatives[0].get('content', '')
                if word:
                    full_transcript_words.append(word)
                    print(word, end=" ", flush=True)

    client.add_event_handler(
        event_name=ServerMessageType.AddTranscript,
        event_handler=transcript_handler
    )

    print("\n[Starting real-time transcription. Speak into your mic.]")
    print("[Press Ctrl+C to stop the recording and generate the summary]\n")
    
    # Create a wrapper for the PyAudio stream that exposes a read() method
    class MicWrapper:
        def read(self, chunk_size):
            return stream.read(chunk_size, exception_on_overflow=False)

    try:
        await client.run(MicWrapper(), transcription_config, audio_settings)
    except KeyboardInterrupt:
        print("\n\n[Recording stopped by user. Closing streams...]")
    finally:
        # Cleanup Audio
        stream.stop_stream()
        stream.close()
        p.terminate()

        # Compile transcript and summarize
        final_text = " ".join(full_transcript_words).strip()
        if final_text:
            print(f"\nFinal Transcript recorded length: {len(final_text)} characters.")
            generate_summary(final_text)
        else:
            print("\n[No transcription recorded. Re-run and ensure your microphone is working.]")

if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
