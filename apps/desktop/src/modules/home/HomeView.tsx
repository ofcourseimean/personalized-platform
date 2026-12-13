import { emitTo } from '@tauri-apps/api/event'
import { ArrowRight, BookOpenText, MessageCircle, PenLine, Plus, RefreshCw } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { moduleStatus } from '../../domain/moduleAvailability'
import { formatLocalDate } from '../../domain/localDate'
import { beijingDate, generateDailyQuestion, isBeijingMorningReady, isLowQualityDailyQuestion } from '../../infrastructure/dailyQuestionProvider'
import { useLibraryStore } from '../../state/useLibraryStore'
import { HomeMoodCard } from '../mood/HomeMoodCard'
import { useLiveDate } from './homeDate'
import './homeDay.css'
import { TodayDesk } from './TodayDesk'
import { continueWriting } from './continueWriting'

export function HomeView() {
  const { data, selectChapter, createWork, saveMoodEntry, deleteMoodEntry, saveDailyQuestion, startDailyQuestionDiary, setCompanionDesktop } = useLibraryStore()
  const { work: activeWork, chapter: latestChapter, words: totalWords, progress } = continueWriting(data)
  const writing = moduleStatus(data.settings.modules, 'writing')
  const writingEnabled = writing.enabled && writing.available
  const today = useLiveDate()
  const { now } = today
  const [questionError, setQuestionError] = useState('')
  const [questionBusy, setQuestionBusy] = useState(false)
  const [retry, setRetry] = useState(0)
  const generating = useRef(false)
  const questionDate = beijingDate()
  const dailyQuestion = data.planner.dailyQuestions.find((item) => item.date === questionDate)
  const replaceLowQualityQuestion = dailyQuestion ? isLowQualityDailyQuestion(dailyQuestion.question) : false

  useEffect(() => {
    const ensureQuestion = async () => {
      if (!writingEnabled || !isBeijingMorningReady() || (dailyQuestion && !replaceLowQualityQuestion) || generating.current) return
      generating.current = true
      setQuestionBusy(true)
      setQuestionError('')
      try { saveDailyQuestion(await generateDailyQuestion(data.companion, data.planner.dailyQuestions, data.settings.trust, questionDate)) }
      catch (error) { setQuestionError(error instanceof Error ? error.message : '今天的问题暂时没有抵达') }
      finally { generating.current = false; setQuestionBusy(false) }
    }
    void ensureQuestion()
    const timer = window.setInterval(() => void ensureQuestion(), 60_000)
    return () => window.clearInterval(timer)
  }, [dailyQuestion, data.companion, data.planner.dailyQuestions, data.settings.trust, questionDate, replaceLowQualityQuestion, retry, saveDailyQuestion, writingEnabled])

  const talkAboutQuestion = async () => {
    if (!dailyQuestion) return
    setCompanionDesktop(true)
    if ('__TAURI_INTERNALS__' in window) await emitTo('main', 'companion:chat-open-request', { draft: `我想聊聊今天的朝问：${dailyQuestion.question}` })
  }

  return (
    <main className="home-view scroll-view">
      <header className="home-greeting">
        <p className="eyebrow">{today.month}{today.day}日 · {today.weekday}</p>
        <h1>{today.greeting}，欢迎回到一隅</h1>
      </header>

      <TodayDesk now={now} writingEnabled={writingEnabled} />

      {writingEnabled && <section className="home-resume" aria-label="继续写作">
        <div>
          <h2>{latestChapter?.title || activeWork?.title || '新建作品'}</h2>
          {activeWork && <p>{latestChapter ? activeWork.title + ' · ' : ''}{activeWork.locked ? '作品已锁定' : `${totalWords.toLocaleString()} 字 · ${progress}%`}</p>}
        </div>
        <div className="card-actions">
          {latestChapter && <button className="primary-button" onClick={() => selectChapter(latestChapter.id)}><BookOpenText size={16} />继续写作<ArrowRight size={15} /></button>}
          <button className="ghost-button" onClick={createWork}><Plus size={16} />新建作品</button>
        </div>
        {latestChapter && (latestChapter.summary || latestChapter.plainText) && <details className="home-resume-preview"><summary>章节预览</summary><p>{latestChapter.summary || latestChapter.plainText.slice(0, 70)}</p></details>}
      </section>}

      <HomeMoodCard date={formatLocalDate(now)} entries={data.planner.moodEntries} onSave={saveMoodEntry} onDelete={deleteMoodEntry} />

      {writingEnabled && (
      <section className={`morning-question-card ${dailyQuestion?.tone === 'sharp' ? 'sharp' : ''}`}>
        <header><div className="morning-question-title"><p className="eyebrow">朝问 <span>每日一页</span></p><h2>留一个问题，与今天同行</h2></div><div className="morning-question-meta">{dailyQuestion?.topic && <span>{dailyQuestion.topic}</span>}<time>{questionDate.slice(5).replace('-', ' / ')} · 08:00</time></div></header>
        {dailyQuestion ? <div className="morning-question-content"><article className="morning-question-copy"><h3>{dailyQuestion.question}</h3><p>{dailyQuestion.background}</p><div className="morning-question-follow-up"><span>再往深处</span><blockquote>{dailyQuestion.followUp}</blockquote></div></article><div className="morning-question-actions"><button className="primary-button" onClick={() => startDailyQuestionDiary(dailyQuestion)}><PenLine size={15} />写下想法</button><button className="ghost-button" onClick={() => void talkAboutQuestion()}><MessageCircle size={15} />和伙伴谈谈</button></div></div>
          : <div className="morning-question-pending"><p>{questionBusy ? '正在为今天留下一个值得慢慢想的问题…' : isBeijingMorningReady() ? questionError || '今天的问题暂时没有抵达。' : '清晨八点，新的问题会来到这里。'}</p>{questionError && <button className="ghost-button" onClick={() => setRetry((value) => value + 1)}><RefreshCw size={14} />再试一次</button>}</div>}
      </section>
      )}
    </main>
  )
}
