import { Button } from './ui/button'
import { Input } from './ui/input'
import '@fontsource-variable/dm-sans'
import React, { useState, useEffect, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Target,
  MessagesSquare,
  Sparkles,
  Mic,
  Send,
  UserRound,
  Trophy,
  Activity,
  Zap,
  X,
  Sun,
  Moon,
  LogOut,
  LogIn,
  Bell,
  BellOff
} from 'lucide-react'
import './style.css'

const path = '/matches/demo/'
// Ordered by Problem Statement priority: M2/M3 Live (+ Scorecard/Graphs) -> M4 Predict -> M5 Chat -> M6 Ask
const tabs = ['Live', 'Predict', 'Chat', 'Ask', 'Scorecard', 'Graphs']

async function api(url, data, method) {
  const token = JSON.parse(sessionStorage.session || 'null')?.token
  const res = await fetch('/api' + url, {
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {})
    },
    method: method || (data ? 'POST' : 'GET'),
    ...(data !== undefined ? { body: JSON.stringify(data) } : {})
  })
  if (!res.ok) {
    throw Error(
      {
        401: 'Check your login or sign in again.',
        409: url.includes('signup')
          ? 'Email already registered.'
          : 'Over locked or already predicted.',
        422: 'Message blocked. Keep it friendly.',
        429: 'Slow down. Try again in 10 seconds.',
        503: 'Moderation unavailable. Try again shortly.'
      }[res.status] || 'Request failed. Check your input and retry.'
    )
  }
  return res.json()
}

function useTheme() {
  const [theme, setTheme] = useState(() => {
    const attr = document.documentElement.dataset.theme
    if (attr === 'light' || attr === 'dark') return attr
    return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark'
  })

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    document.documentElement.classList.toggle('dark', theme === 'dark')
    try {
      localStorage.setItem('krikbuzz-theme', theme)
    } catch {}
    const meta = document.querySelector('meta[name="theme-color"]')
    if (meta) meta.setAttribute('content', theme === 'dark' ? '#151d25' : '#ffffff')
  }, [theme])

  return { theme, toggle: () => setTheme(t => (t === 'dark' ? 'light' : 'dark')) }
}

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.register('/sw.js').catch(() => console.warn('Offline shell unavailable'))
}

const snapshotKey = 'krikbuzz:demo:v1'
function readSnapshot() {
  try {
    const saved = JSON.parse(localStorage.getItem(snapshotKey))
    if (saved?.match?.id === 'demo' && saved.balls?.[0]?.seq === saved.match.seq) return saved
  } catch { /* Browser storage can be disabled. */ }
  return {}
}

function useFeed() {
  const [saved] = useState(readSnapshot)
  const [match, setMatch] = useState(saved.match)
  const [balls, setBalls] = useState(saved.balls || [])
  const [online, setOnline] = useState(false)
  const [chat, setChat] = useState([])
  const [board, setBoard] = useState([])

  useEffect(() => {
    if (!online || !balls.length || balls[0].seq !== match?.seq) return
    const timeout = setTimeout(() => {
      try { localStorage.setItem(snapshotKey, JSON.stringify({ match, balls })) }
      catch { /* Live updates still work without storage. */ }
    }, 100)
    return () => clearTimeout(timeout)
  }, [match, balls, online])

  useEffect(() => {
    let ws, timer, closed = false, cursor, loop, initialHead = -1, retries = 0
    function addChat(list) {
      setChat(old =>
        Array.from(new Map([...old, ...list].map(m => [m.id, m])).values())
          .sort((a, b) => Number(b.id) - Number(a.id))
          .slice(0, 50)
      )
    }
    async function connect() {
      try {
        if (cursor === undefined) {
          const m = (await api('/matches')).matches.find(m => m.id === 'demo')
          const resume = saved.match && saved.match.seq <= m.seq && saved.match.loop === m.loop
          cursor = resume ? saved.match.seq : Math.max(0, m.seq - 340)
          if (!resume) setBalls([])
          initialHead = m.seq
          loop = m.loop
          setMatch(m)
        }
        if (closed) return
        ws = new WebSocket(
          (location.protocol === 'https:' ? 'wss' : 'ws') +
            '://' +
            location.host +
            '/ws?matchId=demo&since=' +
            cursor
        )
        ws.onopen = () => {
          retries = 0
          setOnline(true)
          api(path + 'chat').then(r => addChat(r.messages)).catch(() => {})
          api(path + 'leaderboard').then(r => setBoard(r.leaderboard)).catch(() => {})
        }
        ws.onmessage = ({ data }) => {
          const b = JSON.parse(data)
          if (b.type === 'summary') return setMatch(m =>
            (m.recap?.seq || 0) < b.recap.seq ? {...m, recap:b.recap} : m)
          if (b.type === 'chat') return addChat([b])
          if (b.type === 'leaderboard' && b.loop === loop) return setBoard(b.leaderboard)
          if (b.type === 'commentary') {
            return setBalls(old =>
              old.map(x =>
                x.seq === b.seq
                  ? {
                      ...x,
                      commentary: b.commentary,
                      commentarySource: b.commentarySource ?? x.commentarySource,
                      commentaryProvider: b.commentaryProvider ?? x.commentaryProvider,
                      commentaryModel: b.commentaryModel ?? x.commentaryModel,
                      commentaryStatus: b.commentaryStatus ?? 'done',
                      commentaryGeneratedAt: b.commentaryGeneratedAt ?? x.commentaryGeneratedAt,
                      _liveTyped: true
                    }
                  : x
              )
            )
          }
          if (b.type !== 'ball' || b.seq <= cursor) return
          if (b.seq !== cursor + 1) return ws.close()
          cursor = b.seq
          if (b.loop < loop) return
          if (b.loop !== loop) {
            loop = b.loop
            setBoard([])
          }
          const ballItem =
            b.seq > initialHead && b.commentaryStatus === 'pending'
              ? { ...b, _awaitingCommentary: true }
              : b
          setMatch(m =>
            b.seq < m.seq
              ? m
              : {
                  ...m,
                  ...b,
                  target: b.innings === 1 ? null : m.innings === 1 ? m.score.runs + 1 : m.target
                }
          )
          setBalls(old => [ballItem, ...old].filter(x => x.loop === b.loop).slice(0, 340))
        }
        ws.onclose = retry
      } catch {
        retry()
      }
    }
    function retry() {
      setOnline(false)
      if (!closed) {
        timer = setTimeout(connect, Math.min(8000, 500 * 2 ** retries++) + Math.random() * 400)
      }
    }
    const offline = () => {
      setOnline(false)
      ws?.close()
    }
    window.addEventListener('offline', offline)
    connect()
    return () => {
      closed = true
      window.removeEventListener('offline', offline)
      clearTimeout(timer)
      ws?.close()
    }
  }, [])

  return { match, balls, online, chat, board }
}

function badge(b) {
  const n = b.runsBatter + b.runsExtra
  return b.isWicket
    ? 'W'
    : b.extraType
      ? n + { wide: 'wd', noball: 'nb', bye: 'b', legbye: 'lb' }[b.extraType]
      : String(n)
}

function outcomeMeta(b) {
  if (!b) return { text: '–', sub: 'WAIT', kind: 'is-dot' }
  const label = badge(b)
  if (b.isWicket) return { text: 'W', sub: 'WICKET!', kind: 'wicket' }
  if (b.extraType === 'wide') return { text: label, sub: 'WIDE', kind: 'extra' }
  if (b.extraType === 'noball') return { text: label, sub: 'NO BALL', kind: 'extra' }
  if (b.extraType === 'bye') return { text: label, sub: 'BYE', kind: 'extra' }
  if (b.extraType === 'legbye') return { text: label, sub: 'LEG BYE', kind: 'extra' }
  if (b.runsBatter === 6) return { text: '6', sub: 'SIX!', kind: 'six' }
  if (b.runsBatter === 4) return { text: '4', sub: 'FOUR!', kind: 'four' }
  if (b.runsBatter === 0) return { text: '0', sub: 'DOT', kind: 'is-dot' }
  return { text: String(b.runsBatter), sub: b.runsBatter === 1 ? 'RUN' : 'RUNS', kind: 'run' }
}

function Dot({ ball }) {
  const label = badge(ball)
  const extraClass = ball.extraType && !ball.isWicket ? ' d-extra' : ''
  return <b className={'dot d' + label + extraClass}>{label}</b>
}

const total = balls => balls.reduce((n, x) => n + x.runsExtra + x.runsBatter, 0)

const typedCommentarySeqs = new Set()

function markTypedSeq(seq) {
  typedCommentarySeqs.add(seq)
  if (typedCommentarySeqs.size > 400) {
    typedCommentarySeqs.delete(typedCommentarySeqs.values().next().value)
  }
}

function prefersReducedMotion() {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
}

function ballOutcomeLead(ball) {
  if (ball.isWicket) return 'Wicket'
  if (ball.extraType === 'wide') return 'Wide'
  if (ball.extraType === 'noball') return 'No ball'
  if (ball.extraType === 'legbye') return 'Leg bye'
  if (ball.extraType === 'bye') return 'Bye'
  const bat = Number(ball.runsBatter) || 0
  if (bat === 0) return 'Dot ball'
  if (bat === 1) return '1 run'
  if (bat === 4) return 'Four'
  if (bat === 6) return 'Six'
  return `${bat} runs`
}

function commentaryTail(lead, rawText) {
  const clean = String(rawText || '').trim()
  if (!clean) return ''
  // Hide bare server placeholder strings ("1 run.", "Dot ball.", "Bowled!", "wide — 1 total runs.").
  if (/^(dot ball\.?|bowled!?|\d+\s+runs?\.?|(wide|noball|no[- ]?ball|bye|legbye|leg[- ]?bye)\s+—\s+\d+\s+total\s+runs?\.?)$/i.test(clean)) {
    return ''
  }
  const stripped = clean
    .replace(/^(dot ball|no\s+run|four(?: runs)?|six(?: runs)?|maximum|boundary|wicket|wide(?: ball)?|no[- ]?ball|leg[- ]?bye|bye|single|one run|\d+\s+runs?)\s*[!.,—:-]\s*/i, '')
    .trim()
  if (stripped.length >= 10 && stripped !== clean) {
    return stripped.charAt(0).toUpperCase() + stripped.slice(1)
  }
  if (lead.toLowerCase() === 'wide' && /^wide\s+ball\s+/i.test(clean)) {
    const rest = clean.replace(/^wide\s+ball\s+/i, '').trim()
    return rest ? rest.charAt(0).toUpperCase() + rest.slice(1) : clean
  }
  if (lead.toLowerCase() === 'no ball' && /^no[- ]?ball\s+/i.test(clean)) {
    const rest = clean.replace(/^no[- ]?ball\s+/i, '').trim()
    return rest ? rest.charAt(0).toUpperCase() + rest.slice(1) : clean
  }
  return clean
}

function CommentaryText({ ball, isLatest }) {
  const [timedOut, setTimedOut] = useState(false)
  const lead = ballOutcomeLead(ball)
  const rawText = ball.commentary || ''
  const tail = commentaryTail(lead, rawText)
  const waitingForAi =
    ball.commentaryStatus === 'pending' &&
    !ball._liveTyped &&
    (ball._awaitingCommentary || isLatest) &&
    !timedOut

  const shouldAnimate =
    isLatest &&
    Boolean(ball._liveTyped) &&
    Boolean(tail) &&
    !typedCommentarySeqs.has(ball.seq) &&
    !prefersReducedMotion()

  const shouldFadeAppend =
    !isLatest &&
    Boolean(ball._liveTyped) &&
    Boolean(tail) &&
    !typedCommentarySeqs.has(ball.seq) &&
    !prefersReducedMotion()

  const [typedLen, setTypedLen] = useState(() => (shouldAnimate ? 0 : tail.length))
  const activeKeyRef = useRef('')

  useEffect(() => {
    if (!waitingForAi) return
    const id = setTimeout(() => setTimedOut(true), 11500)
    return () => clearTimeout(id)
  }, [waitingForAi, ball.seq])

  useEffect(() => {
    if (waitingForAi) return
    if (!shouldAnimate) {
      setTypedLen(tail.length)
      if (ball._liveTyped) markTypedSeq(ball.seq)
      return
    }
    const key = ball.seq + ':' + tail
    if (activeKeyRef.current === key) return
    activeKeyRef.current = key
    const durationMs = Math.max(220, Math.min(400, tail.length * 7))
    const startedAt = performance.now()
    let raf = 0
    setTypedLen(0)
    const tick = now => {
      const progress = Math.min(1, (now - startedAt) / durationMs)
      const next = Math.ceil(progress * tail.length)
      if (progress >= 1) {
        setTypedLen(tail.length)
        markTypedSeq(ball.seq)
        return
      }
      setTypedLen(next)
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [waitingForAi, shouldAnimate, ball.seq, ball._liveTyped, tail])

  if (waitingForAi) {
    return (
      <p className="commentary-generating" aria-label={`${lead}. Waiting for commentary`}>
        <span className="comm-lead">{lead}</span>
        <span className="typing-wave typing-wave-inline" aria-hidden="true">
          <span />
          <span />
          <span />
        </span>
      </p>
    )
  }

  if (!tail) {
    return (
      <p>
        <span className="comm-lead">{lead}</span>
      </p>
    )
  }

  const key = ball.seq + ':' + tail
  const isTyping = shouldAnimate && (activeKeyRef.current !== key || typedLen < tail.length)
  if (!isTyping) {
    return (
      <p className={shouldFadeAppend ? 'comm-append-fade' : undefined}>
        <span className="comm-lead">{lead}</span>
        <span className="comm-sep"> — </span>
        {tail}
      </p>
    )
  }
  const shownLen = activeKeyRef.current !== key ? 0 : typedLen

  // Pre-reserve every word's final line position with invisible remaining chars
  // so words never start on line 1 and jump to line 2 while typing.
  const tokens = tail.split(/(\s+)/)
  let offset = 0
  const nodes = tokens.map((tok, i) => {
    const start = offset
    offset += tok.length
    if (!tok) return null
    if (/^\s+$/.test(tok)) return <React.Fragment key={i}>{tok}</React.Fragment>
    const visCount = Math.max(0, Math.min(tok.length, shownLen - start))
    const shown = tok.slice(0, visCount)
    const rest = tok.slice(visCount)
    const showCaretHere = shownLen >= start && shownLen <= start + tok.length
    return (
      <span className="tw-word" key={i}>
        {shown}
        {showCaretHere && (
          <span className="tw-caret-anchor">
            <span className="type-caret" />
          </span>
        )}
        {rest && <span className="tw-ghost">{rest}</span>}
      </span>
    )
  })

  return (
    <p className="commentary-typing">
      <span className="sr-only">{`${lead} — ${tail}`}</span>
      <span aria-hidden="true">
        <span className="comm-lead">{lead}</span>
        <span className="comm-sep"> — </span>
        {nodes}
      </span>
    </p>
  )
}

function SparklesIcon({ size = 20, ...props }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true" {...props}>
      <path fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" d="M9.813 15.904L9 18.75l-.813-2.846a4.5 4.5 0 0 0-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 0 0 3.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 0 0 3.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 0 0-3.09 3.09m8.445-7.188L18 9.75l-.259-1.035a3.38 3.38 0 0 0-2.455-2.456L14.25 6l1.036-.259a3.38 3.38 0 0 0 2.455-2.456L18 2.25l.259 1.035a3.38 3.38 0 0 0 2.456 2.456L21.75 6l-1.035.259a3.38 3.38 0 0 0-2.456 2.456m-1.365 11.852L16.5 21.75l-.394-1.183a2.25 2.25 0 0 0-1.423-1.423L13.5 18.75l1.183-.394a2.25 2.25 0 0 0 1.423-1.423l.394-1.183l.394 1.183a2.25 2.25 0 0 0 1.423 1.423l1.183.394l-1.183.394a2.25 2.25 0 0 0-1.423 1.423"/>
    </svg>
  )
}

function CricketSeriesIcon({ size = 24 }) {
  return (
    <img
      src="/icons/icc.png"
      width={size}
      height={size}
      className="brand-logo"
      alt=""
      aria-hidden="true"
    />
  )
}

function TeamCrest({ name }) {
  const key = String(name || '').toLowerCase()
  const src = key.includes('india')
    ? '/icons/bcci.png'
    : key.includes('australia')
      ? '/icons/aus.png'
      : null
  if (!src) return null
  return <img src={src} className="team-crest" alt="" aria-hidden="true" />
}

function Score({ m, balls, first, openOvers }) {
  const s = m.score
  const last = balls[0]
  const recent = balls.filter(x => x.over === last?.over).reverse()
  const chasing = m.innings === 2
  const meta = outcomeMeta(last)

  function team(name, score, right = false) {
    return (
      <div className={'team-col' + (right ? ' is-right' : '')}>
        {!right && <TeamCrest name={name} />}
        <div className="team-info">
          <small className="team-name-row">{name}</small>
          <div>
            {score ? (
              <>
                <strong>
                  {score.runs}-{score.wickets}
                </strong>{' '}
                <span>({score.overs})</span>
              </>
            ) : (
              <span>Yet to bat</span>
            )}
          </div>
        </div>
        {right && <TeamCrest name={name} />}
      </div>
    )
  }

  return (
    <section className="hero" aria-live="polite">
      <div className="teams">
        {team(m.teamA, chasing ? first : s, false)}
        <div
          key={last?.seq ?? 'init'}
          className={'ball-ticker ' + meta.kind}
          aria-label={last ? `Last ball: ${meta.sub} (${meta.text})` : 'Waiting for first ball'}
        >
          <span className="ticker-val">{meta.text}</span>
          <span className="ticker-sub">{meta.sub}</span>
        </div>
        {team(m.teamB, chasing ? s : null, true)}
      </div>
      <div className="rates">
        {chasing
          ? m.teamB + ' need ' + Math.max(0, m.target - s.runs) + ' from ' + (m.oversPerInnings * 6 - s.legalBalls) + ' balls'
          : m.teamA + ' batting first'}
        <span>CRR {s.runRate.toFixed(2)}</span>
      </div>
      <div className="over">
        Over {last?.over || 1}
        <div>
          {recent.map(x => (
            <Dot key={x.seq} ball={x} />
          ))}
          {Array.from({ length: Math.max(0, 6 - recent.filter(x => x.isLegal).length) }, (_, i) => (
            <i key={i} />
          ))}
        </div>
        = {total(recent)}
        <Button variant="ghost" onClick={openOvers}>
          Overs ›
        </Button>
      </div>
    </section>
  )
}

function Graphs({ balls }) {
  if (!balls.length) {
    return (
      <article>
        <p role="status">Waiting for deliveries to chart…</p>
      </article>
    )
  }
  const byOver = new Map()
  for (const b of balls) {
    if (!byOver.has(b.over)) byOver.set(b.over, [])
    byOver.get(b.over).push(b)
  }
  const overs = [...byOver.values()].sort((a, b) => a[0].over - b[0].over)
  const peak = Math.max(10, ...overs.map(total))
  const chronological = balls.slice().reverse()
  const runs = Math.max(1, balls[0]?.score.runs || 0)

  return (
    <article>
      <h3>
        Runs per over<small>Current innings</small>
      </h3>
      <div className="bars">
        {overs.map(o => (
          <div key={o[0].over}>
            <span style={{ height: (110 * total(o)) / peak }}>
              <b>{total(o)}</b>
            </span>
            <small>{o[0].over}</small>
          </div>
        ))}
      </div>
      <h3>
        Worm<small>{balls[0]?.score.runs || 0} runs</small>
      </h3>
      <svg className="worm" viewBox="0 0 320 120" role="img" aria-label="Cumulative runs by delivery">
        <polyline
          fill="none"
          stroke="var(--worm)"
          strokeWidth="2.2"
          points={
            '0,116 ' +
            chronological
              .map((x, i) => (320 * (i + 1)) / balls.length + ',' + (116 - (110 * x.score.runs) / runs))
              .join(' ')
          }
        />
      </svg>
      <div className="between">
        <small>Start</small>
        <small>{balls[0]?.score.overs} ov</small>
      </div>
    </article>
  )
}

function Card({ m, history }) {
  const [selectedInnings, setSelectedInnings] = useState(m.innings)

  useEffect(() => {
    setSelectedInnings(m.innings)
  }, [m.loop, m.innings])

  const inn1 = history.filter(x => x.innings === 1)
  const inn2 = history.filter(x => x.innings === 2)
  const inn1Score = inn1[0]?.score || (m.innings === 1 ? m.score : m.recap?.score)
  const inn2Score = inn2[0]?.score || (m.innings === 2 ? m.score : null)

  const balls = selectedInnings === 1 ? inn1 : inn2
  const chronological = balls.slice().sort((a, b) => a.seq - b.seq)
  const battingTeam = selectedInnings === 1 ? m.teamA : m.teamB

  // Preserve exact batting entry order (fixed even while batters remain not out)
  const byBatter = new Map()
  for (const b of chronological) {
    if (!byBatter.has(b.batter)) byBatter.set(b.batter, [])
    byBatter.get(b.batter).push(b)
  }
  const grouped = [...byBatter.entries()]

  const extrasByType = balls.reduce(
    (acc, b) => {
      if (b.extraType) acc[b.extraType] = (acc[b.extraType] || 0) + b.runsExtra
      return acc
    },
    { wide: 0, noball: 0, bye: 0, legbye: 0 }
  )
  const extrasTotal = balls.reduce((n, b) => n + b.runsExtra, 0)

  function pillLabel(team, score) {
    const code = team.slice(0, 3).toUpperCase()
    return score ? `${code} ${score.runs}-${score.wickets} (${score.overs})` : code
  }

  return (
    <article>
      <div className="innings-switch" role="tablist" aria-label="Select innings">
        <button
          type="button"
          role="tab"
          aria-selected={selectedInnings === 1}
          className={'innings-pill' + (selectedInnings === 1 ? ' active' : '')}
          onClick={() => setSelectedInnings(1)}
        >
          {pillLabel(m.teamA, inn1Score)}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={selectedInnings === 2}
          disabled={!inn2.length && m.innings < 2}
          className={'innings-pill' + (selectedInnings === 2 ? ' active' : '')}
          onClick={() => setSelectedInnings(2)}
        >
          {pillLabel(m.teamB, inn2Score)}
        </button>
      </div>

      <h3>
        {battingTeam} batting<small>Innings {selectedInnings}</small>
      </h3>
      {grouped.length ? (
        <>
          <table>
            <thead>
              <tr>
                {['Batter', 'R', 'B', '4s', '6s', 'SR'].map(h => (
                  <th key={h}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {grouped.map(([name, list]) => {
                const runs = list.reduce((n, x) => n + x.runsBatter, 0)
                const faced = list.filter(x => x.extraType !== 'wide').length
                const outBall = list.find(x => x.isWicket)
                return (
                  <tr key={name}>
                    <td>
                      <span className="batter-name">
                        {name}
                        {!outBall && <em className="not-out">*</em>}
                      </span>
                      <small className="batter-status">
                        {outBall ? `b ${outBall.bowler}` : 'not out'}
                      </small>
                    </td>
                    <td>{runs}</td>
                    <td>{faced}</td>
                    <td>{list.filter(x => x.runsBatter === 4).length}</td>
                    <td>{list.filter(x => x.runsBatter === 6).length}</td>
                    <td>{faced ? ((runs * 100) / faced).toFixed(1) : '–'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          <p className="extras-line">
            <span>Extras</span>
            <b>
              {extrasTotal}{' '}
              <small>
                (wd {extrasByType.wide}, nb {extrasByType.noball}, b {extrasByType.bye}, lb {extrasByType.legbye})
              </small>
            </b>
          </p>
        </>
      ) : (
        <p role="status">No deliveries recorded for {battingTeam} yet.</p>
      )}
    </article>
  )
}

const COMM_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'highlights', label: 'Highlights' },
  { id: 'overs', label: 'Overs' },
  { id: 'wickets', label: 'W' },
  { id: 'sixes', label: '6s' },
  { id: 'fours', label: '4s' },
  { id: 'extras', label: 'Extras' }
]

function CricketBatIcon({ className = '', size = 16 }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <g transform="rotate(38 12 12)">
        <rect x="10.5" y="1.4" width="3" height="6.2" rx="1.2" fill="currentColor" opacity="0.88" />
        <path
          d="M10.5 7.2h3l2.2 2.4v10.8a2.1 2.1 0 0 1-2.1 2.1h-3.2a2.1 2.1 0 0 1-2.1-2.1V9.6l2.2-2.4Z"
          fill="currentColor"
        />
      </g>
    </svg>
  )
}

function CricketBallIcon({ className = '', size = 15 }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9.5" fill="#dc2626" />
      <g transform="rotate(-38 12 12)">
        <line x1="12" y1="3.1" x2="12" y2="20.9" stroke="#ffffff" strokeWidth="1.5" strokeLinecap="round" opacity="0.92" />
        <line x1="9.8" y1="6.2" x2="14.2" y2="6.2" stroke="#ffffff" strokeWidth="1.35" strokeLinecap="round" opacity="0.92" />
        <line x1="9.4" y1="10" x2="14.6" y2="10" stroke="#ffffff" strokeWidth="1.35" strokeLinecap="round" opacity="0.92" />
        <line x1="9.4" y1="14" x2="14.6" y2="14" stroke="#ffffff" strokeWidth="1.35" strokeLinecap="round" opacity="0.92" />
        <line x1="9.8" y1="17.8" x2="14.2" y2="17.8" stroke="#ffffff" strokeWidth="1.35" strokeLinecap="round" opacity="0.92" />
      </g>
    </svg>
  )
}

function Live({ balls, match }) {
  const [filter, setFilter] = useState('all')
  const last = balls[0]
  if (!last) {
    return (
      <article>
        <p role="status">Waiting for the first ball…</p>
      </article>
    )
  }

  const batterStats = new Map()
  const firstSeq = new Map()
  const outBatters = new Set()
  const bowlerStats = new Map()
  for (let i = balls.length - 1; i >= 0; i--) {
    const b = balls[i]
    if (!firstSeq.has(b.batter)) firstSeq.set(b.batter, b.seq)
    const bat = batterStats.get(b.batter) || { runs: 0, balls: 0 }
    bat.runs += Number(b.runsBatter)
    if (b.extraType !== 'wide') bat.balls += 1
    batterStats.set(b.batter, bat)
    if (b.isWicket) outBatters.add(b.batter)

    const bowl = bowlerStats.get(b.bowler) || { runs: 0, wickets: 0, legalBalls: 0 }
    bowl.runs += Number(b.runsBatter) + (b.extraType === 'wide' || b.extraType === 'noball' ? Number(b.runsExtra) : 0)
    if (b.isWicket) bowl.wickets += 1
    if (b.isLegal) bowl.legalBalls += 1
    bowlerStats.set(b.bowler, bowl)
  }

  const seenNotOut = []
  for (const b of balls) {
    if (!outBatters.has(b.batter) && !seenNotOut.includes(b.batter)) seenNotOut.push(b.batter)
  }

  // On a wicket delivery, keep the dismissed batter visible & greyed out until the next ball arrives.
  let crease = []
  if (last.isWicket) {
    const partnerName =
      match?.survivingPartner && match.survivingPartner !== last.batter
        ? match.survivingPartner
        : seenNotOut[0] || (match?.partner && match.partner !== last.batter ? match.partner : null)
    crease.push({ name: last.batter, onStrike: false, isOut: true })
    if (partnerName) crease.push({ name: partnerName, onStrike: false, isOut: false })
  } else {
    const strikerName = match?.striker || seenNotOut[0] || last.batter
    const partnerName =
      match?.partner && match.partner !== strikerName
        ? match.partner
        : seenNotOut.find(n => n !== strikerName) || null
    crease.push({ name: strikerName, onStrike: true, isOut: outBatters.has(strikerName) })
    if (partnerName) crease.push({ name: partnerName, onStrike: false, isOut: outBatters.has(partnerName) })
  }

  // Keep batter rows in fixed batting-entry order — only the bat icon moves when strike rotates.
  crease.sort((a, b) => (firstSeq.get(a.name) ?? Number.MAX_SAFE_INTEGER) - (firstSeq.get(b.name) ?? Number.MAX_SAFE_INTEGER))

  const bowlerName = last.bowler
  const bowlFig = bowlerStats.get(bowlerName) || { runs: 0, wickets: 0, legalBalls: 0 }
  const bowlOvers = `${Math.floor(bowlFig.legalBalls / 6)}.${bowlFig.legalBalls % 6}`

  const overSummaries = new Map()
  for (const b of balls) {
    const cur = overSummaries.get(b.over) || { over: b.over, runs: 0, wickets: 0, legal: 0, bowler: b.bowler }
    cur.runs += b.runsBatter + b.runsExtra
    if (b.isWicket) cur.wickets += 1
    if (b.isLegal) cur.legal += 1
    overSummaries.set(b.over, cur)
  }
  const completedOvers = [...overSummaries.values()]
    .filter(o => o.legal >= 6)
    .sort((a, b) => b.over - a.over)

  const filteredBalls = balls.filter(x => {
    if (filter === 'all') return true
    if (filter === 'highlights') return x.isWicket || x.runsBatter === 4 || x.runsBatter === 6
    if (filter === 'wickets') return x.isWicket
    if (filter === 'sixes') return x.runsBatter === 6
    if (filter === 'fours') return x.runsBatter === 4
    if (filter === 'extras') return Boolean(x.extraType)
    return false
  })

  return (
    <>
      <article className="players crease-card" aria-label="Batters and bowler">
        <div className="crease-batters">
          <div className="crease-head">
            <small className="crease-label">BATTERS</small>
            <small className="crease-label crease-col-stat">R (B)</small>
          </div>
          {crease.map(p => {
            const st = batterStats.get(p.name) || { runs: 0, balls: 0 }
            return (
              <div
                key={p.name}
                className={
                  'crease-row' +
                  (p.onStrike && !p.isOut ? ' is-striker' : '') +
                  (p.isOut ? ' is-out' : '')
                }
              >
                <span className="crease-name">
                  <b className="player-text">{p.name}</b>
                  {p.onStrike && !p.isOut && <CricketBatIcon className="strike-bat" size={14} />}
                  {p.isOut && <span className="out-tag">OUT</span>}
                </span>
                <span className="crease-fig">
                  <strong>{st.runs}</strong>
                  <em>({st.balls})</em>
                </span>
              </div>
            )
          })}
        </div>
        <div className="crease-bowler">
          <small className="crease-label right">BOWLER</small>
          <div className="crease-row bowler-row">
            <b className="bowler-name">{bowlerName}</b>
          </div>
          <div className="crease-row bowler-row bowler-stats">
            <CricketBallIcon className="icon-ball" size={13} />
            <span className="bowler-fig">
              <strong>{bowlFig.wickets}-{bowlFig.runs}</strong>
              <em>({bowlOvers})</em>
            </span>
          </div>
        </div>
      </article>
      <article>
        <h3>
          Commentary <small>Latest first</small>
        </h3>
        <div className="commentary-filters" role="group" aria-label="Filter commentary">
          {COMM_FILTERS.map(f => (
            <button
              key={f.id}
              type="button"
              className={'filter-pill' + (filter === f.id ? ' active' : '')}
              aria-pressed={filter === f.id}
              onClick={() => setFilter(f.id)}
            >
              {f.label}
            </button>
          ))}
        </div>

        {filter === 'overs' ? (
          completedOvers.length ? (
            completedOvers.map(o => (
              <div className="over-summary-row" key={o.over}>
                <span className="over-tag">OV {o.over}</span>
                <div>
                  <b>
                    {o.runs} {o.runs === 1 ? 'run' : 'runs'}
                    {o.wickets ? ` · ${o.wickets} wkt${o.wickets > 1 ? 's' : ''}` : ''}
                  </b>
                  <small>Bowled by {o.bowler}</small>
                </div>
              </div>
            ))
          ) : (
            <p className="filter-empty" role="status">No completed overs yet.</p>
          )
        ) : filteredBalls.length ? (
          filteredBalls.map((x, i) => {
            const eventLabel = x.isWicket
              ? 'WICKET'
              : x.extraType === 'wide'
                ? 'WIDE'
                : x.extraType === 'noball'
                  ? 'NO BALL'
                  : x.extraType === 'bye'
                    ? 'BYE'
                    : x.extraType === 'legbye'
                      ? 'LEG BYE'
                      : x.runsBatter === 6
                        ? 'SIX'
                        : x.runsBatter === 4
                          ? 'FOUR'
                          : ''
            return (
              <div className={'delivery' + (!i && filter === 'all' ? ' latest' : '') + (x.isWicket ? ' is-wicket' : x.runsBatter === 6 ? ' is-six' : x.runsBatter === 4 ? ' is-four' : '')} key={x.seq}>
                <span>
                  {x.over - 1}.{x.ballInOver}
                </span>
                <Dot ball={x} />
                <div>
                  <div className="delivery-meta">
                    <small>
                      {x.bowler} to {x.batter}
                    </small>
                    {eventLabel && (
                      <span className={'event-tag ' + (x.isWicket ? 'wicket' : x.runsBatter === 6 ? 'six' : x.runsBatter === 4 ? 'four' : 'extra')}>
                        {eventLabel}
                      </span>
                    )}
                    {!i && filter === 'all' && (
                      <span
                        className={'ai-inline-badge' + (x.commentaryStatus === 'pending' && !x._liveTyped ? ' is-generating' : '')}
                        aria-label="AI commentary"
                        title="AI commentary"
                      >
                        <SparklesIcon size={15} />
                      </span>
                    )}
                  </div>
                  <CommentaryText ball={x} isLatest={!i && filter === 'all'} />
                </div>
                {!i && filter === 'all' && (
                  <span
                    className={'ai-glass-badge' + (x.commentaryStatus === 'pending' && !x._liveTyped ? ' is-generating' : '')}
                    aria-label="AI commentary"
                    title="AI commentary"
                  >
                    <SparklesIcon size={20} />
                  </span>
                )}
              </div>
            )
          })
        ) : (
          <p className="filter-empty" role="status">No deliveries match this filter yet.</p>
        )}
      </article>
    </>
  )
}

function formatTime(value) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

function initials(name) {
  return String(name || 'F')
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map(p => p[0]?.toUpperCase() || '')
    .join('')
}

function ChatPanel({ chat, user, busy, error, onSend, onSignIn, isActive }) {
  const [text, setText] = useState('')
  const scrollRef = useRef()
  const stickRef = useRef(true)
  const sentIdsRef = useRef(new Set())
  const ordered = [...chat].reverse()

  function onScroll() {
    const el = scrollRef.current
    if (!el) return
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 72
  }

  useEffect(() => {
    const el = scrollRef.current
    if (el && (stickRef.current || isActive)) {
      el.scrollTop = el.scrollHeight
    }
  }, [chat.length, isActive])

  function submit(e) {
    e.preventDefault()
    const clean = text.trim()
    if (!clean || busy) return
    onSend(clean, id => {
      if (id !== undefined) sentIdsRef.current.add(String(id))
      setText('')
      stickRef.current = true
    })
  }

  return (
    <article className="chat-card" aria-label="Fan chat">
      <div className="chat-head">
        <h3>
          <MessagesSquare />
          Fan chat
        </h3>
        <div className="chat-pills">
          <span className="chat-pill">{chat.length} msgs</span>
          <span className="chat-pill">5 / 10s</span>
        </div>
      </div>

      <div className="chat-scroll" ref={scrollRef} onScroll={onScroll} role="log" aria-live="polite">
        {ordered.length ? (
          ordered.map(x => {
            const mine = Boolean(user && (sentIdsRef.current.has(String(x.id)) || x.name === user.name))
            return (
              <div className={'chat-row' + (mine ? ' mine' : '')} key={x.id}>
                {!mine && (
                  <span className="chat-avatar" aria-hidden="true">
                    {initials(x.name)}
                  </span>
                )}
                <div className="chat-bubble">
                  <div className="chat-bubble-meta">
                    <b>{mine ? 'You' : x.name}</b>
                    {x.createdAt && <time>{formatTime(x.createdAt)}</time>}
                  </div>
                  <p>{x.text}</p>
                </div>
              </div>
            )
          })
        ) : (
          <div className="chat-empty">
            <MessagesSquare size={26} />
            <p>Be the first to cheer!</p>
            <small>Messages update live for everyone watching.</small>
          </div>
        )}
      </div>

      <div className="chat-footer">
        {error && (
          <p className="alert-bar chat-alert" role="alert">
            {error}
          </p>
        )}
        {user ? (
          <>
            <form className="chat-composer" onSubmit={submit}>
              <Input
                aria-label="Message"
                maxLength={400}
                required
                placeholder="Type a message…"
                value={text}
                onChange={e => setText(e.target.value)}
              />
              <Button
                className="chat-send"
                type="submit"
                size="icon"
                disabled={busy || !text.trim()}
                aria-label="Send message"
              >
                <Send size={16} />
              </Button>
            </form>
            <div className="chat-hint">
              <span>Moderated live · keep it friendly</span>
              {text.length > 280 && <span>{text.length}/400</span>}
            </div>
          </>
        ) : (
          <div className="chat-signin">
            <span>Sign in to join the fan chat.</span>
            <Button type="button" size="sm" onClick={onSignIn}>
              Sign in
            </Button>
          </div>
        )}
      </div>
    </article>
  )
}

const Speech = window.SpeechRecognition || window.webkitSpeechRecognition

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4)
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/')
  const raw = atob(base64)
  return Uint8Array.from([...raw].map(c => c.charCodeAt(0)))
}

function WicketAlertsButton() {
  const supported =
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  const [enabled, setEnabled] = useState(false)
  const [publicKey, setPublicKey] = useState('')
  const [subscribed, setSubscribed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [hint, setHint] = useState('')

  useEffect(() => {
    if (!supported) return
    let active = true
    api('/push/public-key')
      .then(async res => {
        if (!active || !res.enabled || !res.publicKey) return
        setEnabled(true)
        setPublicKey(res.publicKey)
        const reg = await navigator.serviceWorker.getRegistration('/sw.js')
        const existing = await reg?.pushManager.getSubscription()
        if (active) setSubscribed(Boolean(existing))
      })
      .catch(() => {})
    return () => { active = false }
  }, [supported])

  if (!supported || !enabled) return null

  async function toggle() {
    setBusy(true)
    setHint('')
    try {
      const reg = (await navigator.serviceWorker.getRegistration('/sw.js')) || (await navigator.serviceWorker.register('/sw.js'))
      await navigator.serviceWorker.ready
      if (subscribed) {
        const sub = await reg.pushManager.getSubscription()
        if (sub) {
          await api(path + 'push/subscribe', { endpoint: sub.endpoint }, 'DELETE').catch(() => {})
          await sub.unsubscribe()
        }
        setSubscribed(false)
        setHint('Wicket alerts off')
      } else {
        const perm = await Notification.requestPermission()
        if (perm !== 'granted') {
          setHint('Notifications blocked in browser settings')
          return
        }
        const sub =
          (await reg.pushManager.getSubscription()) ||
          (await reg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: urlBase64ToUint8Array(publicKey)
          }))
        await api(path + 'push/subscribe', sub.toJSON(), 'POST')
        setSubscribed(true)
        setHint('Wicket alerts on')
      }
    } catch {
      setHint('Could not update wicket alerts')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className={'icon-toggle alert-toggle' + (subscribed ? ' is-subscribed' : '')}
      disabled={busy}
      onClick={toggle}
      aria-pressed={subscribed}
      aria-label={hint || (subscribed ? 'Disable wicket push notifications' : 'Enable wicket push notifications')}
      title={hint || (subscribed ? 'Wicket alerts on — click to mute' : 'Enable wicket push alerts')}
    >
      {subscribed ? <Bell size={16} /> : <BellOff size={16} />}
    </Button>
  )
}

function App() {
  const { theme, toggle: toggleTheme } = useTheme()
  const { match: m, balls: history, online, chat, board } = useFeed()
  const balls = history.filter(x => x.innings === m?.innings)
  const first = history.find(x => x.innings === 1)?.score

  const [tabIndex, setTabIndex] = useState(0)
  const [prevTabIndex, setPrevTabIndex] = useState(0)
  const [settling, setSettling] = useState(false)
  const [dragX, setDragX] = useState(0)
  const [dragging, setDragging] = useState(false)

  const [user, setUser] = useState(() => JSON.parse(sessionStorage.session || 'null')?.user)
  const [signup, setSignup] = useState(false)
  const dialog = useRef()
  const viewportRef = useRef()
  const tabRefs = useRef([])
  const settleTimerRef = useRef()
  const gestureRef = useRef({ active: false, lock: null, x: 0, y: 0, dx: 0, t: 0, width: 360 })

  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [question, setQuestion] = useState('')
  const [answer, setAnswer] = useState('')
  const [pick, setPick] = useState('')
  const [listening, setListening] = useState(false)

  const tab = tabs[tabIndex]

  function selectTab(nextIndex) {
    const clamped = Math.max(0, Math.min(tabs.length - 1, nextIndex))
    if (clamped !== tabIndex) {
      setPrevTabIndex(tabIndex)
      setSettling(true)
      clearTimeout(settleTimerRef.current)
      settleTimerRef.current = setTimeout(() => setSettling(false), 320)
      setError('')
    }
    setTabIndex(clamped)
    setDragX(0)
    setDragging(false)
    tabRefs.current[clamped]?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' })
  }

  useEffect(() => () => clearTimeout(settleTimerRef.current), [])

  function panelClass(idx) {
    if (idx === tabIndex) return 'swipe-panel'
    const keepVisible = dragging || (settling && idx === prevTabIndex)
    return 'swipe-panel ' + (keepVisible ? 'peeking' : 'collapsed')
  }

  function onTouchStart(e) {
    if (e.touches.length !== 1) return
    if (e.target.closest?.('input, textarea, .over div, .bars, .commentary-filters, .innings-switch')) return
    const touch = e.touches[0]
    gestureRef.current = {
      active: true,
      lock: null,
      x: touch.clientX,
      y: touch.clientY,
      dx: 0,
      t: performance.now(),
      width: viewportRef.current?.offsetWidth || window.innerWidth || 360
    }
  }

  function onTouchMove(e) {
    const g = gestureRef.current
    if (!g.active || e.touches.length !== 1) return
    const touch = e.touches[0]
    const dx = touch.clientX - g.x
    const dy = touch.clientY - g.y
    if (!g.lock) {
      if (Math.hypot(dx, dy) < 8) return
      g.lock = Math.abs(dx) > Math.abs(dy) * 1.15 ? 'x' : 'y'
      if (g.lock === 'x') setDragging(true)
    }
    if (g.lock !== 'x') return
    g.dx = dx
    const atEdge = (tabIndex === 0 && dx > 0) || (tabIndex === tabs.length - 1 && dx < 0)
    setDragX(atEdge ? dx * 0.25 : dx)
  }

  function onTouchEnd() {
    const g = gestureRef.current
    if (!g.active) return
    g.active = false
    if (g.lock !== 'x') {
      setDragging(false)
      setDragX(0)
      return
    }
    const elapsed = Math.max(1, performance.now() - g.t)
    const velocity = g.dx / elapsed
    const threshold = g.width * 0.22
    if (g.dx < -threshold || velocity < -0.35) {
      selectTab(tabIndex + 1)
    } else if (g.dx > threshold || velocity > 0.35) {
      selectTab(tabIndex - 1)
    } else {
      setDragging(false)
      setDragX(0)
    }
  }

  function onTabKeyDown(e) {
    if (e.key === 'ArrowRight') {
      e.preventDefault()
      selectTab((tabIndex + 1) % tabs.length)
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault()
      selectTab((tabIndex - 1 + tabs.length) % tabs.length)
    }
  }

  async function run(fn) {
    setBusy(true)
    setError('')
    try {
      await fn()
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  function auth(e) {
    e.preventDefault()
    const data = Object.fromEntries(new FormData(e.target))
    run(async () => {
      const r = await api('/auth/' + (signup ? 'signup' : 'login'), data)
      sessionStorage.session = JSON.stringify(r)
      setUser(r.user)
      dialog.current.close()
    })
  }

  function voice() {
    const mic = new Speech()
    mic.lang = 'en-IN'
    mic.onresult = e => setQuestion(e.results[0][0].transcript)
    mic.onerror = () => setError('Microphone unavailable. Type your question instead.')
    mic.onend = () => setListening(false)
    mic.start()
    setListening(true)
  }

  const last = balls[0]
  const next = (last?.over || 0) + 1
  const over = next > m?.oversPerInnings ? 1 : next
  const innings = (m?.innings || 1) + Number(next > m?.oversPerInnings)
  const key = [user?.id, m?.loop, innings, over].join('-')
  const choice = sessionStorage[key]
  const openAuth = (createMode = false) => {
    setError('')
    setSignup(Boolean(createMode))
    dialog.current.showModal()
  }
  const login = (
    <Button type="button" className="cta-btn" onClick={() => openAuth(false)}>
      <LogIn size={16} />
      Sign in to {tab.toLowerCase()}
    </Button>
  )

  return (
    <>
      <header>
        <div className="between">
          <b className="brand">
            <CricketSeriesIcon size={24} />
            {m ? (
              <span>
                {m.teamA.slice(0, 3).toUpperCase()} vs {m.teamB.slice(0, 3).toUpperCase()}
                <span className="brand-format">, T20</span>
              </span>
            ) : (
              'Krikbuzz'
            )}
          </b>
          <small className={online ? 'on' : ''}>● {online ? 'LIVE' : 'CONNECTING'}</small>
          <div className="header-actions">
            <WicketAlertsButton />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="icon-toggle"
              onClick={toggleTheme}
              aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
              title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
            >
              {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
            </Button>
            <Button
              type="button"
              variant={user ? 'outline' : 'default'}
              size="sm"
              className={user ? 'user-trigger signed-in' : 'user-trigger signed-out'}
              onClick={() => openAuth(false)}
            >
              <UserRound size={14} />
              <span>{user?.name || 'Sign in'}</span>
            </Button>
          </div>
        </div>
      </header>

      <main>
        {m ? (
          <>
            <nav role="tablist" aria-label="Match sections" onKeyDown={onTabKeyDown}>
              {tabs.map((name, idx) => (
                <Button
                  key={name}
                  ref={el => {
                    tabRefs.current[idx] = el
                  }}
                  type="button"
                  role="tab"
                  variant="ghost"
                  id={`tab-${name.toLowerCase()}`}
                  aria-controls={`panel-${name.toLowerCase()}`}
                  aria-selected={idx === tabIndex}
                  tabIndex={idx === tabIndex ? 0 : -1}
                  onClick={() => selectTab(idx)}
                >
                  {name}
                </Button>
              ))}
            </nav>

            <Score m={m} balls={balls} first={first} openOvers={() => selectTab(5)} />

            {!online && (
              <p className="status-bar" role="status">
                Offline or reconnecting · last score {m.score.runs}/{m.score.wickets} at {m.score.overs} ov
              </p>
            )}
            {error && tab !== 'Chat' && (
              <p className="alert-bar" role="alert">
                {error}
              </p>
            )}

            <div
              className="swipe-viewport"
              ref={viewportRef}
              onTouchStart={onTouchStart}
              onTouchMove={onTouchMove}
              onTouchEnd={onTouchEnd}
              onTouchCancel={onTouchEnd}
            >
              <div
                className={'swipe-track' + (dragging ? ' dragging' : '')}
                style={{
                  transform: `translate3d(calc(${-tabIndex * 100}% + ${dragX}px), 0, 0)`
                }}
              >
                <section
                  className={panelClass(0)}
                  role="tabpanel"
                  id="panel-live"
                  aria-labelledby="tab-live"
                  aria-hidden={tabIndex !== 0}
                >
                  {m.recap && m.recap.loop === m.loop && <details className="recap">
                    <summary>
                      <span className="recap-title">
                        <Sparkles size={14} className="recap-ai-icon" aria-hidden="true" />
                        Innings {m.recap.innings} highlights · {m.recap.score.runs}/{m.recap.score.wickets}
                      </span>
                      <span className='recap-hint'/>
                    </summary>
                    {m.recap.highlights.map(line => <p key={line}>{line}</p>)}
                  </details>}
                  <Live balls={balls} match={m} />
                </section>

                <section
                  className={panelClass(1)}
                  role="tabpanel"
                  id="panel-predict"
                  aria-labelledby="tab-predict"
                  aria-hidden={tabIndex !== 1}
                >
                  <article>
                    <h3>
                      <Target />
                      Predict the over
                    </h3>
                    {innings > 2 ? (
                      <p>Predictions reopen next match.</p>
                    ) : (
                      <>
                        <p>
                          Innings {innings} · How many runs in over {over}?
                        </p>
                        <small>Exact +10 pts · Adjacent +3 pts</small>
                        <div className="choices">
                          {['0-5', '6-10', '11+'].map(bucket => (
                            <Button
                              key={bucket}
                              type="button"
                              aria-pressed={choice === bucket}
                              disabled={!online || busy || !!choice}
                              onClick={() =>
                                user
                                  ? run(async () => {
                                      await api(path + 'predictions', { innings, over, bucket })
                                      sessionStorage[key] = bucket
                                      setPick('Over ' + over + ' · ' + bucket + ' runs locked in')
                                    })
                                  : openAuth(false)
                              }
                            >
                              {bucket}
                            </Button>
                          ))}
                        </div>
                        {!user ? (
                          login
                        ) : (
                          <p role="status">
                            {pick || (choice ? 'Prediction saved' : 'Choose once before the over starts.')}
                          </p>
                        )}
                      </>
                    )}
                  </article>
                  <article>
                    <h3>
                      <Trophy />
                      Leaderboard
                    </h3>
                    {board.length ? (
                      board.map((x, i) => (
                        <p className="between board-row" key={x.userId}>
                          <span>
                            <span className="rank-num">{i + 1}</span>
                            {x.name}
                          </span>
                          <b>{x.points} pts</b>
                        </p>
                      ))
                    ) : (
                      <p>No scored predictions yet.</p>
                    )}
                  </article>
                </section>

                <section
                  className={panelClass(2)}
                  role="tabpanel"
                  id="panel-chat"
                  aria-labelledby="tab-chat"
                  aria-hidden={tabIndex !== 2}
                >
                  <ChatPanel
                    chat={chat}
                    user={user}
                    busy={busy}
                    error={tab === 'Chat' ? error : ''}
                    isActive={tabIndex === 2}
                    onSignIn={() => openAuth(false)}
                    onSend={(message, onSuccess) =>
                      run(async () => {
                        const created = await api(path + 'chat', { text: message })
                        onSuccess(created?.id)
                      })
                    }
                  />
                </section>

                <section
                  className={panelClass(3)}
                  role="tabpanel"
                  id="panel-ask"
                  aria-labelledby="tab-ask"
                  aria-hidden={tabIndex !== 3}
                >
                  <article>
                    <h3>
                      <Sparkles />
                      Ask the match
                    </h3>
                    <small>Answers strictly from this innings&apos; stored data</small>
                    <form
                      onSubmit={e => {
                        e.preventDefault()
                        run(async () => setAnswer((await api(path + 'ask', { question })).answer))
                      }}
                    >
                      <Input
                        aria-label="Question"
                        required
                        maxLength={300}
                        placeholder={listening ? 'Listening…' : 'Ask about the match'}
                        value={question}
                        onChange={e => setQuestion(e.target.value)}
                      />
                      {Speech && (
                        <Button
                          type="button"
                          size="icon"
                          variant="outline"
                          aria-label="Voice input"
                          disabled={listening}
                          onClick={voice}
                        >
                          <Mic size={16} />
                        </Button>
                      )}
                      <Button type="submit" size="icon" disabled={busy} aria-label="Ask question">
                        <Send size={16} />
                      </Button>
                    </form>
                    {(busy || answer) && (
                      <p className="answer-box" role="status">
                        {busy ? 'Checking match data…' : answer}
                      </p>
                    )}
                    <div className="chips">
                      {[
                        'Who is the top scorer?',
                        'How many sixes?',
                        'What happened in the last over?'
                      ].map(q => (
                        <Button
                          key={q}
                          type="button"
                          className="chip"
                          onClick={() => setQuestion(q)}
                        >
                          {q}
                        </Button>
                      ))}
                    </div>
                  </article>
                </section>

                <section
                  className={panelClass(4)}
                  role="tabpanel"
                  id="panel-scorecard"
                  aria-labelledby="tab-scorecard"
                  aria-hidden={tabIndex !== 4}
                >
                  <Card m={m} history={history} />
                </section>

                <section
                  className={panelClass(5)}
                  role="tabpanel"
                  id="panel-graphs"
                  aria-labelledby="tab-graphs"
                  aria-hidden={tabIndex !== 5}
                >
                  <Graphs balls={balls} />
                </section>
              </div>
            </div>
          </>
        ) : (
          <article>
            <p role="status">Connecting to the match… Retrying automatically.</p>
          </article>
        )}
      </main>

      <dialog ref={dialog} className="auth-dialog" onClose={() => setError('')}>
        {user ? (
          <>
            <div className="dialog-head">
              <h3>Account</h3>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Close"
                className="dialog-close"
                onClick={() => dialog.current.close()}
              >
                <X size={18} />
              </Button>
            </div>
            <div className="account-summary">
              <span className="account-avatar" aria-hidden="true">
                {initials(user.name)}
              </span>
              <div className="account-meta">
                <b>{user.name}</b>
                {user.email && <small>{user.email}</small>}
              </div>
              {user.role && <span className="role-pill">{user.role}</span>}
            </div>
            <div className="dialog-actions">
              <Button
                type="button"
                className="full-btn"
                onClick={() => dialog.current.close()}
              >
                Back to match
              </Button>
              <Button
                type="button"
                variant="outline"
                className="full-btn signout-btn"
                onClick={() => {
                  delete sessionStorage.session
                  setUser(null)
                  setPick('')
                  dialog.current.close()
                }}
              >
                <LogOut size={16} />
                Sign out
              </Button>
            </div>
          </>
        ) : (
          <>
            <div className="dialog-head">
              <div>
                <h3>{signup ? 'Create account' : 'Sign in'}</h3>
                <small className="dialog-sub">
                  {signup
                    ? 'Join to predict overs and chat live.'
                    : 'Welcome back to Krikbuzz Live.'}
                </small>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Close"
                className="dialog-close"
                onClick={() => dialog.current.close()}
              >
                <X size={18} />
              </Button>
            </div>
            {error && (
              <p className="alert-bar chat-alert" role="alert">
                {error}
              </p>
            )}
            <form className="auth-form" onSubmit={auth}>
              {signup && <Input name="name" required placeholder="Name" aria-label="Name" />}
              <Input type="email" name="email" required placeholder="Email" aria-label="Email" />
              <Input
                name="password"
                type="password"
                minLength={8}
                required
                placeholder="Password (8+ characters)"
                aria-label="Password"
              />
              <Button type="submit" className="full-btn auth-submit" disabled={busy}>
                {busy ? 'Please wait…' : signup ? 'Create account' : 'Sign in'}
              </Button>
            </form>
            <div className="auth-divider">
              <span>{signup ? 'Already have an account?' : 'New to Krikbuzz Live?'}</span>
            </div>
            <Button
              type="button"
              variant="outline"
              className="full-btn auth-switch"
              onClick={() => {
                setSignup(!signup)
                setError('')
              }}
            >
              {signup ? 'Sign in instead' : 'Create new account'}
            </Button>
          </>
        )}
      </dialog>
    </>
  )
}

createRoot(document.getElementById('root')).render(<App />)
