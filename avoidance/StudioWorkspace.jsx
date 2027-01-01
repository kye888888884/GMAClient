import { lazy, Suspense, useState } from 'react'
import { Keyboard, LockKeyhole, Music2, Redo2, Settings2, StepBack, StepForward, Undo2 } from 'lucide-react'
import MarkerInspector from "./MarkerInspector.jsx"
import { PreviewSettings } from "./PreviewSettings.jsx"
import { LiveScreen } from "../src/live/LiveScreen.jsx"
import { useStudioEditor } from "./useStudioEditor.js"
import { TimelineRooms } from '../studio/src/ui/TimelineRooms'
import { WaveformTrack } from '../studio/src/ui/WaveformTrack'
import { ToastStack } from '../studio/src/ui/components/ToastStack'
import { formatTime as timecode } from '../studio/src/utils/time'
const GmlStudio = lazy(() => import('../studio/src/gml/ui/GmlStudio'))

const audioLoadStatus = {loadPhase:'idle',analyzeProgress:0,analyzeStage:''}

export default function StudioWorkspace({local}) {
  const {project,transport,toasts,setNotice,dismissToast,copyToastMessage,historyState,undoTimeline,redoTimeline,
    setPreview,setRooms,setSeed,selected,updateGml,updateMarkerName,addMarker,copySelectedMarkers,pasteCopiedMarkers,
    copiedMarkerCount,targetMarkers,recentlyAddedMarkerId,selectedId,revealMarkerId,revealMarkerRequest,selectMarker,
    beginMarkerDrag,changeMarkerTime,endMarkerDrag,deleteMarkers,moveMarkers,updateMarkerColors,rangeSelection,
    setRangeSelection,setLoopRange,inspected,closeInspector,setMarkerFrame} = useStudioEditor(local)
  const {gmlStatus,gameInput,toggleInput,activeRoom,enabled,roomStart,playing,
    frame,bulletCount,playerDead,snapshotBar,rate,bgmVolume,setBgmVolume,sfxVolume,setSfxVolume,sfxMuted,setSfxMuted,
    previewOptionsOpen,setPreviewOptionsOpen,timelineHeight,timelineDrag,canvasFrameSize,stage,previewWrap,
    timelineDock,transportTime,transportFrame,activeBulletReadout,engineInstance,music,duration,
    pause,play,jump,runGml,switchRate,stepFrame,inspectGml,width,height} = transport
  const {gml,fps,preview} = project
  const [choosingRooms,setChoosingRooms] = useState(false)
  const [settingsOpen,setSettingsOpen] = useState(false)

  const historyButtons = <>
    <button type="button" className="top-action gm-history" aria-label="실행 취소" title="실행 취소 (Ctrl+Z)" disabled={!historyState.undo}
      onClick={undoTimeline}><Undo2 size={15}/>실행 취소</button>
    <button type="button" className="top-action gm-history" aria-label="다시 실행" title="다시 실행 (Ctrl+Y)" disabled={!historyState.redo}
      onClick={redoTimeline}><Redo2 size={15}/>다시 실행</button>
  </>
  return <div className="app-shell gml-mode">
    <div className="workspace">
      <Suspense fallback={null}>
        <GmlStudio project={gml} status={gmlStatus} onUpdate={updateGml}
          projectToolbar={local.toolbar(project,historyButtons)}
          onInspect={inspectGml} onNotice={setNotice} onSave={() => void local.save()} onRun={runGml}
          marker={enabled ? selected : undefined} setMarker={updateMarkerName} seed={project.seed ?? 0x6d2b79f5}
          setSeed={setSeed} />
      </Suspense>
      <main className="main-column">
        <div className="section-heading preview-heading">
          <div><span className="section-icon">◈</span><strong>프리뷰</strong><span className="heading-sub">{gmlStatus.room || gml.room}</span></div>
          <button type="button" className="gm-input-toggle studio-config" aria-label="프리뷰 설정"
            title="프리뷰 설정" onClick={() => { pause(); setSettingsOpen(true) }}>
            <Settings2 size={14}/><span>프리뷰 설정</span>
          </button>
          <button ref={transport.inputToggle} type="button" className="gm-input-toggle" aria-pressed={gameInput}
            title="게임 입력 중에도 Ctrl+Space 재생/일시정지 · Ctrl+, 이전 마커 · Ctrl+R 현재 마커 다시 재생 · Ctrl+. 다음 마커 · Ctrl+M 마커 추가 · Esc 해제"
            disabled={gmlStatus.phase === 'error' || !!gmlStatus.ended}
            onMouseDown={e => e.preventDefault()}
            onClick={toggleInput}>
            <Keyboard size={14}/>{gameInput ? 'Esc 해제' : '게임 입력'}
          </button>
          <div className={'live-tag gm-state ' + gmlStatus.phase}><i />
            {gmlStatus.phase === 'error' ? '코드 확인' : gmlStatus.phase === 'starting' ? '코드 적용 중' :
              gmlStatus.phase === 'seeking' ? '탐색 중 ' + Math.round((gmlStatus.progress ?? 0)*100) + '%' :
              gmlStatus.ended ? '실행 종료' : 'LIVE · ' + gmlStatus.backend}
          </div>
        </div>
        {settingsOpen && <PreviewSettings project={project} rooms={local.rooms} width={width} height={height}
          close={() => setSettingsOpen(false)} apply={setPreview} save={local.save} />}
        <div className="preview-wrap" ref={previewWrap} tabIndex={0}
          data-game-input={gameInput}>
          <div className="canvas-frame" style={canvasFrameSize}>
            <LiveScreen stage={stage} />
            {playerDead && (enabled || preview.revive) && <div className="death-shortcuts" role="status">
              {enabled && 'Ctrl+R 마커 재시작'}{enabled && preview.revive && <span>·</span>}{preview.revive && 'T 이어서 진행'}
            </div>}
            {gmlStatus.phase === 'error' && <div className="gm-preview-error" title={gmlStatus.problem?.message}>
              미리보기 중단 · 파일 편집과 저장은 가능합니다
            </div>}
          </div>
          {enabled && inspected && !previewOptionsOpen && !gameInput &&
            <MarkerInspector marker={inspected} fps={fps} rename={updateMarkerName} recolor={updateMarkerColors}
              setFrame={setMarkerFrame} jump={jump} close={closeInspector}/>}
          {previewOptionsOpen && <section id="preview-options-panel" className="preview-options-panel" aria-label="프리뷰 옵션">
            <header>
              <strong>프리뷰 옵션</strong>
              <button type="button" aria-label="옵션 닫기" onClick={() => setPreviewOptionsOpen(false)}>×</button>
            </header>
            <label className="preview-option-volume">
              <span>BGM <output>{Math.round(bgmVolume * 100)}%</output></span>
              <input aria-label="BGM 볼륨" title="BGM 볼륨" type="range" min={0} max={1} step={0.05} value={bgmVolume} onChange={event => setBgmVolume(Number(event.target.value))} />
            </label>
            <label className="preview-option-volume">
              <span>SFX <output>{Math.round(sfxVolume * 100)}%</output></span>
              <input aria-label="효과음 볼륨" type="range" min={0} max={1} step={0.05} value={sfxVolume} onChange={event => setSfxVolume(Number(event.target.value))} />
            </label>
            <button className={`toggle-button preview-option-mute ${sfxMuted ? 'on' : ''}`} onClick={() => setSfxMuted(value => !value)} aria-pressed={sfxMuted}>
              <span>{sfxMuted ? '🔇' : '🔊'}</span> {sfxMuted ? '음소거 해제' : '음소거'}
            </button>
          </section>}
        </div>
        <div className="timeline-resizer" role="separator" aria-label="타임라인 높이 조절"
          onPointerDown={event => {
            timelineDrag.current = { startY: event.clientY, height: timelineHeight }
            document.body.classList.add('resizing-timeline')
            event.preventDefault()
          }} />
        <section ref={timelineDock} className="timeline-dock studio-timeline" tabIndex={-1}
          onPointerDownCapture={event => {
            if (event.target instanceof Element && event.target.closest('.timeline-area')) {
              event.currentTarget.focus({ preventScroll: true })
            }
          }} style={{
          flexBasis: timelineHeight, height: timelineHeight, minHeight: timelineHeight, maxHeight: timelineHeight,
        }}>
          <div ref={snapshotBar} className="snapshot-progress" aria-hidden="true" />
          <div className="timeline-transport">
            <div className="transport-main">
              <button className="gm-frame-btn" disabled={!enabled} title="한 프레임 전" aria-label="한 프레임 전" onClick={() => stepFrame(-1)}><StepBack size={15}/></button>
              <button className="play-button" title="재생/일시정지 (Ctrl+Space)" onClick={() => playing ? pause() : void play()} aria-label={playing ? '일시정지' : '재생'}>{playing ? 'Ⅱ' : '▶'}</button>
              <button className="gm-frame-btn" disabled={!enabled} title="한 프레임 후" aria-label="한 프레임 후" onClick={() => stepFrame(1)}><StepForward size={15}/></button>
              <div className="time-display">
                <span className="transport-time-readout" ref={transportTime}>{timecode(frame / fps) + (enabled ? ' / ' + timecode(duration) : '')}</span>
                <span className="transport-frame-readout" ref={transportFrame}>{'FRAME ' + String(frame).padStart(5, '0')}</span>
                <span className="active-bullet-readout" ref={activeBulletReadout}>
                  {preview.hazards.length ? '탄막 ' + bulletCount.toLocaleString() : '탄막 미지정'}
                </span>
              </div>
              <select aria-label="재생 배속" value={rate} onChange={e => void switchRate(Number(e.target.value))}><option value={0.5}>0.5x</option><option value={1}>1.0x</option></select>
            </div>
            <div className="transport-options">
              <button type="button" className="preview-options-trigger" aria-expanded={previewOptionsOpen}
                aria-controls="preview-options-panel" onClick={() => setPreviewOptionsOpen(open => !open)}>
                ⚙ 옵션
              </button>
              <button className="preview-options-trigger" aria-label="탄막 룸 설정"
                title="탄막 룸 설정" onClick={() => { pause(); setChoosingRooms(true) }}>
                탄막 룸 {project.roomTimelines?.filter(t => t.enabled).length ?? 0}
              </button>
              <span className="gml-music" title={music.title} aria-live="polite">
                <Music2 size={13}/><span>{music.label}</span>
                {music.clip && <small>원곡 {timecode(music.clip.offset)}</small>}
              </span>
            </div>
          </div>
          {choosingRooms && <TimelineRooms rooms={local.rooms} timelines={project.roomTimelines ?? []}
            current={activeRoom} close={() => setChoosingRooms(false)} apply={rooms => {setRooms(rooms); setChoosingRooms(false)}}/>}
          {!enabled ? <div className="room-timeline-locked" role="status">
            <strong><LockKeyhole size={14}/> {activeRoom} · 타임라인 잠김</strong>
            <span>지정한 탄막 룸에 입장하면 재생 위치를 이동할 수 있습니다.</span>
          </div> : <>
          <WaveformTrack key={[activeRoom,roomStart,fps].join(':')}
            headerActions={<div className="timeline-actions">
              <button onClick={addMarker} title="현재 위치에 마커 추가 (M / Ctrl+M)">＋ 마커 (M)</button>
              <button type="button" className="studio-action-button marker-toolbar-action" title="선택한 마커 복사" onClick={copySelectedMarkers} disabled={!targetMarkers.length}>복사</button>
              <button type="button" className="studio-action-button marker-toolbar-action" title="복사한 마커 붙여넣기" onClick={pasteCopiedMarkers} disabled={!copiedMarkerCount}>붙여넣기</button>
            </div>}
            peaks={music.peaks} audioDuration={duration} duration={duration} emptyAudioLabel={music.empty}
            current={frame / fps} recentlyAddedMarkerId={recentlyAddedMarkerId}
            isPlaying={playing} engine={engineInstance}
            markers={project.markers} targetMarkerIds={targetMarkers.map(marker => marker.id)}
            selectedId={selectedId}
            revealMarkerId={revealMarkerId}
            revealMarkerRequest={revealMarkerRequest}
            loadStatus={audioLoadStatus} formatTime={timecode} onSeek={t => void jump(t)} onMarker={selectMarker}
            onMarkerDragStart={beginMarkerDrag} onMarkerTimeChange={changeMarkerTime} onMarkerDragEnd={endMarkerDrag}
            onDeleteMarker={id => deleteMarkers([id])} onDeleteRange={deleteMarkers} onMoveRange={moveMarkers}
            onColorRange={updateMarkerColors} range={rangeSelection} onRangeChange={range => {
              if (range) closeInspector()
              setRangeSelection(range)
            }} onLoopRange={setLoopRange} />
          <div className="timeline-footer"><span><i /> MARKERS <b>{project.markers.length}</b></span>
            <span className="timeline-current-room" title={activeRoom}>{activeRoom}</span>
            <span className="timeline-hint">휠: 좌우 이동 · Ctrl+휠: 확대/축소 · 드래그 범위 선택 · Space+드래그 패닝</span></div>
          </>}
        </section>
      </main>
    </div>
    <footer className="statusbar gm-statusbar">
      <div><span className="status-dot"/> {project.title} · {fps} FPS · {width} × {height}
        {enabled && <><span className="status-separator">|</span> Ctrl+R 마커 재시작</>}
        {preview.revive && '　T 이어서 진행'}{preview.teleport && '　Tab 플레이어 이동'}
      </div>
      <div>{gameInput ? '게임 키 입력 중　 Ctrl+Space 재생/일시정지　 Esc 해제' : 'Space 재생/정지　 Ctrl+Enter 처음부터 실행'}</div>
    </footer>
    <ToastStack toasts={toasts} onDismiss={dismissToast} onCopy={message => { void copyToastMessage(message) }} />
  </div>
}
