import { useEffect, useRef, useState } from 'react'

async function postJson(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(text || `Request failed with ${res.status}`)
  }
  return res.json()
}

export default function App() {
  const socketRef = useRef(null)

  const [isRecording, setIsRecording] = useState(false)
  const [isSummarizing, setIsSummarizing] = useState(false)
  const [connectionStatus, setConnectionStatus] = useState('disconnected') // disconnected | connecting | connected
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')

  const [transcript, setTranscript] = useState('')
  const [summary, setSummary] = useState('')
  const [actionItems, setActionItems] = useState([])

  const summaryReady = Boolean(summary && summary.trim().length > 0)
  const actionItemsReady = actionItems.length > 0

  useEffect(() => {
    return () => {
      if (socketRef.current && socketRef.current.readyState === WebSocket.OPEN) {
        socketRef.current.close()
      }
      setConnectionStatus('disconnected')
    }
  }, [])

  const startRecording = async () => {
    setError('')
    setSummary('')
    setActionItems([])
    setStatus('')
    setTranscript('')

    setConnectionStatus('connecting')

    const wsUrl =
      window.location.protocol === 'https:'
        ? `wss://${window.location.host}/ws/transcript`
        : `ws://${window.location.host}/ws/transcript`

    try {
      const socket = new WebSocket(wsUrl)
      socketRef.current = socket

      socket.onopen = () => {
        setIsRecording(true)
        setConnectionStatus('connected')
        setStatus('Recording... speak now.')
        socket.send(JSON.stringify({ type: 'start' }))
      }

      socket.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data)
          if (msg.type === 'delta' && msg.text) {
            setTranscript((prev) => (prev + msg.text).trim())
          } else if (msg.type === 'final') {
            setIsRecording(false)
            setIsSummarizing(false)
            setStatus('Summary ready.')
            setTranscript(msg.transcript || '')
            setSummary(msg.summary || '')
            setActionItems(Array.isArray(msg.action_items) ? msg.action_items : [])
          } else if (msg.type === 'error') {
            setError(msg.message || 'WebSocket error.')
          }
        } catch {
          // ignore malformed messages
        }
      }

      socket.onerror = () => {
        setError('WebSocket connection error.')
        setIsRecording(false)
        setConnectionStatus('disconnected')
      }

      socket.onclose = () => {
        setIsRecording(false)
        setConnectionStatus('disconnected')
      }
    } catch (e) {
      setError(e?.message ? `Failed to open WebSocket: ${e.message}` : 'Failed to open WebSocket.')
      setConnectionStatus('disconnected')
    }
  }

  const stopRecording = async () => {
    if (!socketRef.current || socketRef.current.readyState !== WebSocket.OPEN) return
    setStatus('Stopping...')
    setIsSummarizing(true)
    socketRef.current.send(JSON.stringify({ type: 'stop' }))
  }

  const clearAll = () => {
    if (socketRef.current && socketRef.current.readyState === WebSocket.OPEN) {
      socketRef.current.close()
    }
    socketRef.current = null

    setIsRecording(false)
    setIsSummarizing(false)
    setConnectionStatus('disconnected')
    setStatus('')
    setError('')
    setTranscript('')
    setSummary('')
    setActionItems([])
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <div className="relative">
        <div aria-hidden className="pointer-events-none absolute -top-24 left-1/2 h-72 w-[62rem] -translate-x-1/2 rounded-full bg-cyan-400/10 blur-3xl" />
      </div>

      <div className="mx-auto w-full max-w-6xl px-4 py-8 sm:py-10">
        <header className="mb-6">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-2xl border border-white/10 bg-white/5 shadow-soft backdrop-blur">
                <span className="text-sm font-extrabold tracking-tight text-cyan-200">MS</span>
              </div>
              <div>
                <h1 className="text-xl font-extrabold tracking-tight sm:text-2xl">Meeting Summarizer</h1>
                <p className="mt-1 text-sm text-slate-400">
                  SaaS-style workflow: live transcript → AI summary → action items.
                </p>
              </div>
            </div>

            <div className="text-right">
              <div className="text-xs text-slate-500">Status</div>
              <div className="mt-1 text-sm font-semibold transition-colors duration-300">
                {status || (isRecording ? 'Recording…' : 'Idle')}
              </div>
              <div className="mt-2 inline-flex items-center gap-2 text-xs">
                <span
                  className={
                    connectionStatus === 'connected'
                      ? 'h-2 w-2 rounded-full bg-emerald-400 shadow-[0_0_12px_rgba(52,211,153,0.8)]'
                      : connectionStatus === 'connecting'
                      ? 'h-2 w-2 animate-pulse rounded-full bg-amber-300'
                      : 'h-2 w-2 rounded-full bg-slate-500'
                  }
                />
                <span className="text-slate-400">
                  {connectionStatus === 'connected'
                    ? 'WebSocket live'
                    : connectionStatus === 'connecting'
                    ? 'Connecting...'
                    : 'Not connected'}
                </span>
              </div>
            </div>
          </div>

          {error ? (
            <div className="mt-4 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-200 transition-opacity duration-300">
              {error}
            </div>
          ) : null}
        </header>

        <div className="grid gap-4 lg:grid-cols-12">
          <section className="lg:col-span-4 rounded-2xl border border-white/10 bg-white/5 p-4 shadow-soft backdrop-blur transition-all duration-300 hover:bg-white/7">
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">Recording</div>
                <div className="mt-1 text-sm font-semibold">
                  {isRecording ? (
                    <span className="inline-flex items-center gap-2">
                      <span className="h-2 w-2 animate-pulse rounded-full bg-red-500 shadow-[0_0_14px_rgba(239,68,68,0.8)]" />
                      Live
                    </span>
                  ) : (
                    'Ready'
                  )}
                </div>
              </div>
              <div className="text-right text-xs text-slate-500">{isSummarizing ? 'AI running…' : ''}</div>
            </div>

            <div className="mt-4 flex flex-col gap-2">
              <button
                type="button"
                onClick={startRecording}
                disabled={isRecording || isSummarizing}
                className="transform rounded-xl bg-cyan-400 px-4 py-2 text-sm font-bold text-slate-950 transition duration-200 hover:-translate-y-0.5 active:translate-y-0 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Start
              </button>
              <button
                type="button"
                onClick={stopRecording}
                disabled={!isRecording || isSummarizing}
                className="transform rounded-xl bg-red-500 px-4 py-2 text-sm font-bold text-white transition duration-200 hover:-translate-y-0.5 active:translate-y-0 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Stop
              </button>
              <button
                type="button"
                onClick={clearAll}
                className="transform rounded-xl border border-white/10 bg-white/5 px-4 py-2 text-sm font-semibold text-slate-200 transition duration-200 hover:bg-white/10 active:translate-y-0.5"
              >
                Clear
              </button>
            </div>

            <div className="mt-4 rounded-xl border border-white/10 bg-black/20 p-3">
              <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">Tip</div>
              <div className="mt-2 text-sm text-slate-300">
                Use Chrome/Edge. Short pauses improve punctuation and action item detection.
              </div>
            </div>
          </section>

          <section className="lg:col-span-8 rounded-2xl border border-white/10 bg-white/5 p-4 shadow-soft backdrop-blur transition-all duration-300 hover:bg-white/7">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">Live Transcript</div>
                <div className="mt-1 text-sm text-slate-300 transition-colors duration-300">
                  {transcript ? 'Updating in real time…' : isRecording ? 'Listening…' : 'Press Start to begin.'}
                </div>
              </div>
              {isSummarizing ? (
                <div className="inline-flex items-center gap-2 text-sm font-semibold text-cyan-200">
                  <span className="h-2 w-2 animate-pulse rounded-full bg-cyan-300" />
                  Summarizing
                </div>
              ) : null}
            </div>

            <textarea
              readOnly
              value={transcript}
              placeholder="Transcript will appear here as you speak…"
              className="mt-4 h-64 w-full resize-none rounded-xl border border-white/10 bg-slate-950/50 p-3 font-mono text-sm leading-relaxed text-slate-100 placeholder:text-slate-500 focus:outline-none"
            />
          </section>

          <section className="lg:col-span-7 rounded-2xl border border-white/10 bg-white/5 p-4 shadow-soft backdrop-blur transition-all duration-300 hover:bg-white/7">
            <div className="flex items-center justify-between gap-3">
              <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">AI Summary</div>
              {summaryReady ? (
                <div className="text-xs text-cyan-200 transition-opacity duration-300">Ready</div>
              ) : (
                <div className="text-xs text-slate-500">Waiting for stop</div>
              )}
            </div>

            <div className="mt-2 rounded-xl border border-white/10 bg-black/20 p-3">
              <div
                className={
                  summaryReady
                    ? 'whitespace-pre-wrap text-sm leading-relaxed text-slate-100 transition-opacity duration-500'
                    : 'text-sm text-slate-400 transition-opacity duration-500 opacity-0'
                }
              >
                {summaryReady ? summary : ''}
              </div>

              {!summaryReady ? (
                <div className="text-sm text-slate-400 transition-opacity duration-500 opacity-100">
                  Summary will appear here after you Stop recording.
                </div>
              ) : null}
            </div>
          </section>

          <section className="lg:col-span-5 rounded-2xl border border-white/10 bg-white/5 p-4 shadow-soft backdrop-blur transition-all duration-300 hover:bg-white/7">
            <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">Action Items</div>
            <ul className="mt-2 space-y-2">
              {actionItemsReady ? (
                actionItems.map((item, idx) => (
                  <li
                    key={`${idx}-${item}`}
                    className="transform rounded-xl border border-white/10 bg-black/20 px-3 py-2 text-sm text-slate-100 transition-all duration-300 hover:-translate-y-0.5"
                  >
                    {item}
                  </li>
                ))
              ) : (
                <li className="rounded-xl border border-white/10 bg-black/20 px-3 py-2 text-sm text-slate-400 transition-opacity duration-300 opacity-100">
                  No action items yet.
                </li>
              )}
            </ul>
          </section>
        </div>
      </div>
    </div>
  )
}

