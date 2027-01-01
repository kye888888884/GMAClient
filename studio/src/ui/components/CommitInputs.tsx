import { useEffect, useRef, useState } from 'react'
import type { InputHTMLAttributes } from 'react'
import type { NumberOrRange } from '../../types/randomRange'
import { getPreviewNumber, isNumberRange } from '../../types/randomRange'
import './CommitInputs.css'

type CommitNumberInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'onBlur'> & {
  value: number
  onCommit: (value: number) => void
}

type CommitTextInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'onBlur'> & {
  value: string
  onCommit: (value: string) => void
}

type CommitInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'onBlur' | 'onKeyDown'> & {
  value: string
  onCommit: (value: string) => void
}

// Track which committed value a draft belongs to. External edits (undo, new
// selection, etc.) replace the draft without an effect or a stale render.
function useDraft(value: string) {
  const [edit, setEdit] = useState<{ source: string; text: string } | null>(null)
  if (edit && edit.source !== value) setEdit(null)
  const draft = edit?.source === value ? edit.text : value
  return [draft, (text: string) => setEdit(text === value ? null : { source: value, text })] as const
}

export function CommitInput({ value, onCommit, type = 'text', ...props }: CommitInputProps) {
  const [draft, setDraft] = useDraft(value)
  const inputRef = useRef<HTMLInputElement>(null)
  const commit = () => {
    if (type === 'number' &&
        ((draft !== '' && !Number.isFinite(Number(draft))) || !inputRef.current?.checkValidity())) {
      inputRef.current?.reportValidity()
      setDraft(value)
      return
    }
    if (draft !== value) {
      onCommit(draft)
      setDraft(value)
    }
  }
  return <input
    {...props}
    ref={inputRef}
    type={type}
    value={draft}
    onChange={event => setDraft(event.target.value)}
    onBlur={commit}
    onKeyDown={event => {
      if (event.key === 'Enter') event.currentTarget.blur()
      else if (event.key === 'Escape') setDraft(value)
    }}
  />
}

export function CommitTextInput({ value, onCommit, ...props }: CommitTextInputProps) {
  const [draft, setDraft] = useDraft(value)
  const commit = () => {
    if (draft !== value) onCommit(draft)
    setDraft(value)
  }
  const className = ['studio-dark-input', props.className].filter(Boolean).join(' ')
  return <input {...props} className={className} type="text" value={draft}
    onChange={event => setDraft(event.target.value)} onBlur={commit}
    onKeyDown={event => {
      if (event.key === 'Enter') event.currentTarget.blur()
      if (event.key === 'Escape') setDraft(value)
    }} />
}

export function CommitNumberInput({ value, onCommit, ...props }: CommitNumberInputProps) {
  const [draft, setDraft] = useDraft(String(value))
  const inputRef = useRef<HTMLInputElement>(null)
  const commit = () => {
    const parsed = Number(draft)
    if (draft.trim() === '' || !Number.isFinite(parsed) || !inputRef.current?.checkValidity()) {
      inputRef.current?.reportValidity()
      setDraft(String(value))
      return
    }
    if (parsed !== value) onCommit(parsed)
    setDraft(String(value))
  }
  const className = ['studio-dark-input', props.className].filter(Boolean).join(' ')
  return <input {...props} className={className} ref={inputRef} type="number" value={draft}
    onChange={event => setDraft(event.target.value)} onBlur={commit}
    onKeyDown={event => {
      if (event.key === 'Enter') event.currentTarget.blur()
      if (event.key === 'Escape') setDraft(String(value))
    }} />
}

interface RandomizableNumberInputProps {
  label: string
  value: NumberOrRange | undefined
  defaultValue: number
  onCommit: (next: NumberOrRange) => void
  min?: number
  max?: number
  step?: number
  integer?: boolean
  unit?: string
}

export function RandomizableNumberInput({
  label, value, defaultValue, onCommit, min, max, step = 1, integer, unit,
}: RandomizableNumberInputProps) {
  const random = isNumberRange(value)
  const preview = getPreviewNumber(value, defaultValue)
  const rangeMin = random ? Math.min(value.min, value.max) : preview
  const rangeMax = random ? Math.max(value.min, value.max) : preview
  const preservedSingleRef = useRef(preview)
  const preservedRangeRef = useRef<{ min: number; max: number }>({ min: preview, max: preview })
  useEffect(() => {
    if (random) preservedRangeRef.current = { min: rangeMin, max: rangeMax }
    else preservedSingleRef.current = preview
  }, [random, preview, rangeMin, rangeMax])
  const common = { min, max, step: integer ? 1 : step, required: true }
  return <div className="randomizable-number-input">
    <div className="randomizable-number-label">
      <span>{label}{unit ? ` (${unit})` : ''}</span>
      <button
        type="button"
        className={`random-toggle ${random ? 'active' : ''}`}
        aria-pressed={random}
        title="값을 결정론적 랜덤 범위로 설정"
        onClick={() => {
          if (!random) {
            const range = preservedRangeRef.current
            onCommit({ min: range.min, max: range.max })
          } else {
            preservedRangeRef.current = { min: rangeMin, max: rangeMax }
            preservedSingleRef.current = rangeMin
            onCommit(preservedSingleRef.current)
          }
        }}>
        랜덤
      </button>
    </div>
    {random
      ? <div className="randomizable-number-range">
        <CommitNumberInput aria-label={`${label} 최솟값`} placeholder="최소" value={rangeMin}
          onCommit={next => {
            onCommit({ min: next, max: Math.max(next, rangeMax) })
          }} {...common} />
        <span>~</span>
        <CommitNumberInput aria-label={`${label} 최댓값`} placeholder="최대" value={rangeMax}
          onCommit={next => {
            onCommit({ min: Math.min(rangeMin, next), max: next })
          }} {...common} />
      </div>
      : <CommitNumberInput aria-label={label} value={preview} onCommit={onCommit} {...common} />}
  </div>
}
