/**
 * Main UI controller for Trade Meeting Minutes Generator.
 */
(function (global) {
  'use strict';

  const AudioMod = global.TradeAudio;
  const STTMod = global.TradeSTT;
  const ParserMod = global.TradeParser;
  const MarkdownMod = global.TradeMarkdown;

  const state = {
    audioBlob: null,
    audioUrl: null,
    audioName: '',
    audioDuration: 0,
    isRecording: false,
    isProcessing: false,
    hasResults: false,
    segments: [],
    rows: [],
    selectedRowId: null,
    playingSegmentIdx: null,
  };

  const els = {};

  function cacheElements() {
    els.meetingTitle = document.getElementById('meetingTitle');
    els.partnerName = document.getElementById('partnerName');
    els.meetingDate = document.getElementById('meetingDate');

    els.recordBtn = document.getElementById('recordBtn');
    els.recordBtnLabel = document.getElementById('recordBtnLabel');
    els.recordTimer = document.getElementById('recordTimer');
    els.fileInput = document.getElementById('fileInput');
    els.fileSelectLabel = document.getElementById('fileSelectLabel');
    els.audioFileLabel = document.getElementById('audioFileLabel');

    els.playerWrap = document.getElementById('playerWrap');
    els.audioPlayer = document.getElementById('audioPlayer');
    els.nowPlayingLabel = document.getElementById('nowPlayingLabel');
    els.generateBtn = document.getElementById('generateBtn');
    els.generatePromptWrap = document.getElementById('generatePromptWrap');
    els.generateBtnStandalone = document.getElementById('generateBtnStandalone');

    els.statusBar = document.getElementById('statusBar');
    els.statusBadge = document.getElementById('statusBadge');
    els.statusText = document.getElementById('statusText');
    els.errorBanner = document.getElementById('errorBanner');
    els.errorMessage = document.getElementById('errorMessage');

    els.resultsSection = document.getElementById('resultsSection');
    els.transcriptList = document.getElementById('transcriptList');
    els.conditionsBody = document.getElementById('conditionsBody');
    els.addRowBtn = document.getElementById('addRowBtn');
    els.evidenceBox = document.getElementById('evidenceBox');
    els.evidenceTitle = document.getElementById('evidenceTitle');
    els.evidenceText = document.getElementById('evidenceText');
    els.playEvidenceBtn = document.getElementById('playEvidenceBtn');
    els.agreedInput = document.getElementById('agreedInput');
    els.openInput = document.getElementById('openInput');

    els.footerFeedback = document.getElementById('footerFeedback');
    els.resetBtn = document.getElementById('resetBtn');
    els.downloadBtn = document.getElementById('downloadBtn');

    els.confirmModal = document.getElementById('confirmModal');
    els.cancelResetBtn = document.getElementById('cancelResetBtn');
    els.confirmResetBtn = document.getElementById('confirmResetBtn');
  }

  let recorder = null;

  function showError(message) {
    els.errorMessage.textContent = message;
    els.errorBanner.hidden = false;
  }

  function clearError() {
    els.errorMessage.textContent = '';
    els.errorBanner.hidden = true;
  }

  function setStatus(kind, badgeText, detailText) {
    els.statusBar.className = 'status-bar' + (kind ? ` status-${kind}` : '');
    els.statusBadge.textContent = badgeText;
    els.statusText.textContent = detailText;
    els.statusBar.hidden = false;
  }

  function clearStatus() {
    els.statusBar.hidden = true;
    els.statusBar.className = 'status-bar';
  }

  function updateControlsState() {
    const hasAudio = Boolean(state.audioBlob);
    const busy = state.isProcessing;
    const rec = state.isRecording;

    els.recordBtn.disabled = busy;
    els.fileInput.disabled = busy || rec;
    if (busy || rec) {
      els.fileSelectLabel.classList.add('disabled');
    } else {
      els.fileSelectLabel.classList.remove('disabled');
    }

    els.generateBtn.disabled = !hasAudio || busy || rec;
    els.generateBtnStandalone.disabled = !hasAudio || busy || rec;
    els.downloadBtn.disabled = !state.hasResults || busy;
  }

  function revokeAudioUrl() {
    if (state.audioUrl) {
      URL.revokeObjectURL(state.audioUrl);
      state.audioUrl = null;
    }
  }

  function loadAudioBlob(blob, displayName, knownDuration) {
    clearError();
    clearStatus();
    revokeAudioUrl();

    state.audioBlob = blob;
    state.audioName = displayName;
    state.audioDuration = knownDuration || 0;
    state.audioUrl = URL.createObjectURL(blob);

    els.audioPlayer.src = state.audioUrl;
    els.playerWrap.hidden = false;
    els.generatePromptWrap.hidden = true;
    els.nowPlayingLabel.textContent = '';
    els.audioFileLabel.textContent = knownDuration
      ? `${displayName} (${AudioMod.formatDuration(knownDuration)})`
      : displayName;

    updateControlsState();
  }

  function clearResults() {
    state.hasResults = false;
    state.segments = [];
    state.rows = [];
    state.selectedRowId = null;
    state.playingSegmentIdx = null;

    els.resultsSection.hidden = true;
    els.transcriptList.innerHTML = '';
    els.conditionsBody.innerHTML = '';
    els.evidenceBox.hidden = true;
    els.agreedInput.value = '';
    els.openInput.value = '';
    updateControlsState();
  }

  function getCellStateClass(field, value) {
    const v = String(value || '').trim();
    if (!v || v === '미언급') return 'cell-unmentioned';
    if (v.includes('확인 필요')) return 'cell-check';
    if (field === 'status' && v.includes('합의') && !v.includes('확인')) return 'cell-agreed';
    return '';
  }

  function playFromTime(startSec, labelText) {
    if (!state.audioUrl || !els.audioPlayer) return;
    const target = Math.max(0, Number(startSec) || 0);
    try {
      els.audioPlayer.currentTime = target;
      const playPromise = els.audioPlayer.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => {});
      }
      els.nowPlayingLabel.textContent = labelText || `재생 위치: ${AudioMod.formatTimestamp(target)}`;
    } catch (_) {}
  }

  function getSelectedRow() {
    return state.rows.find((r) => r.id === state.selectedRowId) || null;
  }

  function isSegmentEvidenceForSelectedRow(seg) {
    const row = getSelectedRow();
    if (!row || !Array.isArray(row.evidence) || row.evidence.length === 0) return false;
    return row.evidence.some(
      (ev) => Math.abs(ev.start - seg.start) < 0.05 && Math.abs(ev.end - seg.end) < 0.05
    );
  }

  function renderTranscript() {
    els.transcriptList.innerHTML = '';
    state.segments.forEach((seg, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'segment-item';
      if (state.playingSegmentIdx === idx) btn.classList.add('is-playing');
      if (isSegmentEvidenceForSelectedRow(seg)) btn.classList.add('is-evidence');

      const meta = document.createElement('div');
      meta.className = 'segment-meta';

      const timeSpan = document.createElement('span');
      timeSpan.className = 'segment-time';
      timeSpan.textContent = `${AudioMod.formatTimestamp(seg.start)} ~ ${AudioMod.formatTimestamp(seg.end)}`;

      const hintSpan = document.createElement('span');
      hintSpan.className = 'segment-play-hint';
      hintSpan.textContent = '▶ 이 구간부터 듣기';

      meta.appendChild(timeSpan);
      meta.appendChild(hintSpan);

      const textDiv = document.createElement('div');
      textDiv.className = 'segment-text';
      textDiv.textContent = seg.text;

      btn.appendChild(meta);
      btn.appendChild(textDiv);
      btn.addEventListener('click', () => {
        state.playingSegmentIdx = idx;
        renderTranscript();
        playFromTime(seg.start, `구간 재생: ${AudioMod.formatTimestamp(seg.start)}`);
      });

      els.transcriptList.appendChild(btn);
    });
  }

  function renderEvidenceBox() {
    const row = getSelectedRow();
    if (!row || !Array.isArray(row.evidence) || row.evidence.length === 0) {
      els.evidenceBox.hidden = true;
      return;
    }
    const label = row.itemName && row.itemName !== '확인 필요' ? row.itemName : '선택한 품목';
    els.evidenceTitle.textContent = `${label} 근거 문장 (${AudioMod.formatTimestamp(row.startTime)})`;
    els.evidenceText.textContent = row.evidence.map((e) => e.text).join(' ');
    els.evidenceBox.hidden = false;
  }

  function selectRow(rowId, shouldPlay) {
    state.selectedRowId = rowId;
    const trs = els.conditionsBody.querySelectorAll('tr');
    trs.forEach((tr) => {
      tr.classList.toggle('is-selected', tr.dataset.rowId === rowId);
    });
    renderTranscript();
    renderEvidenceBox();

    if (shouldPlay) {
      const row = getSelectedRow();
      if (row && Array.isArray(row.evidence) && row.evidence.length > 0) {
        playFromTime(row.startTime, `근거 구간 재생: ${AudioMod.formatTimestamp(row.startTime)}`);
      }
    }
  }

  function renderConditionsTable() {
    els.conditionsBody.innerHTML = '';

    if (state.rows.length === 0) {
      const emptyTr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 6;
      td.style.textAlign = 'center';
      td.style.padding = '16px';
      td.style.color = '#64748b';
      td.textContent = '추출된 품목 조건이 없습니다. "+ 품목 행 추가"로 직접 추가할 수 있습니다.';
      emptyTr.appendChild(td);
      els.conditionsBody.appendChild(emptyTr);
      return;
    }

    const fields = [
      { key: 'itemName', label: '품목' },
      { key: 'unitPrice', label: '단가·통화' },
      { key: 'quantity', label: '수량·단위' },
      { key: 'delivery', label: '납기' },
      { key: 'status', label: '합의 상태' },
    ];

    state.rows.forEach((row) => {
      const tr = document.createElement('tr');
      tr.dataset.rowId = row.id;
      if (state.selectedRowId === row.id) tr.classList.add('is-selected');

      tr.addEventListener('click', (ev) => {
        if (ev.target && ev.target.closest('button')) return;
        if (state.selectedRowId !== row.id) {
          selectRow(row.id, false);
        }
      });

      fields.forEach(({ key, label }) => {
        const td = document.createElement('td');
        const input = document.createElement('input');
        input.type = 'text';
        input.value = row[key] || '';
        input.setAttribute('aria-label', label);
        input.className = 'cell-input ' + getCellStateClass(key, input.value);

        input.addEventListener('focus', () => {
          if (state.selectedRowId !== row.id) {
            selectRow(row.id, false);
          }
        });

        input.addEventListener('input', () => {
          row[key] = input.value;
          input.className = 'cell-input ' + getCellStateClass(key, input.value);
          if (key === 'itemName' && state.selectedRowId === row.id) {
            renderEvidenceBox();
          }
        });

        td.appendChild(input);
        tr.appendChild(td);
      });

      const actionTd = document.createElement('td');
      actionTd.className = 'col-actions';
      const actionWrap = document.createElement('div');
      actionWrap.className = 'row-actions';

      const playBtn = document.createElement('button');
      playBtn.type = 'button';
      playBtn.className = 'btn btn-ghost btn-xs';
      playBtn.textContent = '▶';
      playBtn.title = '근거 구간 원음 듣기';
      playBtn.setAttribute('aria-label', '근거 구간 원음 듣기');
      const hasEvidence = Array.isArray(row.evidence) && row.evidence.length > 0;
      playBtn.disabled = !hasEvidence;
      playBtn.addEventListener('click', () => {
        selectRow(row.id, true);
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn btn-ghost btn-xs';
      delBtn.textContent = '삭제';
      delBtn.setAttribute('aria-label', '품목 행 삭제');
      delBtn.addEventListener('click', () => {
        state.rows = state.rows.filter((r) => r.id !== row.id);
        if (state.selectedRowId === row.id) {
          state.selectedRowId = null;
        }
        renderConditionsTable();
        renderTranscript();
        renderEvidenceBox();
      });

      actionWrap.appendChild(playBtn);
      actionWrap.appendChild(delBtn);
      actionTd.appendChild(actionWrap);
      tr.appendChild(actionTd);

      els.conditionsBody.appendChild(tr);
    });
  }

  function addEmptyRow() {
    const newRow = {
      id: 'manual-' + Date.now() + '-' + Math.floor(Math.random() * 1000),
      itemName: '',
      unitPrice: '미언급',
      quantity: '미언급',
      delivery: '미언급',
      status: '확인 필요',
      evidence: [],
      startTime: 0,
      endTime: 0,
    };
    state.rows.push(newRow);
    state.hasResults = true;
    els.resultsSection.hidden = false;
    renderConditionsTable();
    updateControlsState();

    const lastRowInput = els.conditionsBody.querySelector('tr:last-child input');
    if (lastRowInput) lastRowInput.focus();
  }

  async function handleGenerate() {
    if (!state.audioBlob || state.isProcessing || state.isRecording) return;

    clearError();
    state.isProcessing = true;
    updateControlsState();
    setStatus('preparing', '준비 중', '오디오 데이터를 분석하고 한국어 음성 인식 엔진을 준비하고 있습니다...');

    try {
      const { pcm, duration } = await AudioMod.decodeToMono16k(state.audioBlob);
      state.audioDuration = duration;
      els.audioFileLabel.textContent = `${state.audioName} (${AudioMod.formatDuration(duration)})`;

      const { segments } = await STTMod.transcribe(pcm, duration, (stage) => {
        if (stage === 'preparing') {
          setStatus('preparing', '준비 중', '오프라인 한국어 음성 인식 모델을 메모리에 올리고 있습니다...');
        } else if (stage === 'transcribing') {
          setStatus('transcribing', '받아쓰기 중', '음성을 한국어 텍스트로 변환하고 거래 조건을 추출하고 있습니다...');
        }
      });

      const parsed = ParserMod.parseTranscript(segments);

      state.segments = segments;
      state.rows = parsed.rows;
      state.selectedRowId = parsed.rows.length > 0 ? parsed.rows[0].id : null;
      state.hasResults = true;

      els.agreedInput.value = parsed.agreedText;
      els.openInput.value = parsed.openText;

      renderConditionsTable();
      renderTranscript();
      renderEvidenceBox();

      els.resultsSection.hidden = false;
      setStatus('done', '완료', '받아쓰기와 거래 조건 정리가 완료되었습니다. 숫자와 납기를 원문과 대조해 주세요.');
    } catch (err) {
      clearResults();
      const code = err && err.message ? err.message : '';
      let userMsg;
      if (['EMPTY_AUDIO', 'SILENT_AUDIO', 'DECODE_FAILED', 'AUDIO_CONTEXT_UNSUPPORTED'].includes(code)) {
        userMsg = AudioMod.mapDecodeErrorToMessage(err);
      } else {
        userMsg = STTMod.mapSttErrorToMessage(err);
      }
      setStatus('error', '오류', '음성 처리에 실패했습니다. 아래 안내를 확인한 뒤 다시 시도해 주세요.');
      showError(userMsg);
    } finally {
      state.isProcessing = false;
      updateControlsState();
    }
  }

  function handleRecordToggle() {
    if (state.isProcessing) return;

    if (state.isRecording) {
      if (recorder) recorder.stop();
      return;
    }

    clearError();
    clearStatus();

    recorder = AudioMod.createRecorder({
      onTick(sec) {
        els.recordTimer.textContent = AudioMod.formatDuration(sec);
      },
      onStop(blob, elapsed) {
        state.isRecording = false;
        els.recordBtn.classList.remove('recording');
        els.recordBtnLabel.textContent = '녹음 시작';
        els.recordTimer.hidden = true;
        loadAudioBlob(blob, '마이크 녹음', elapsed);
      },
      onError(message) {
        state.isRecording = false;
        els.recordBtn.classList.remove('recording');
        els.recordBtnLabel.textContent = '녹음 시작';
        els.recordTimer.hidden = true;
        showError(message);
        updateControlsState();
      },
    });

    recorder.start().then((started) => {
      if (!started) return;
      state.isRecording = true;
      els.recordBtn.classList.add('recording');
      els.recordBtnLabel.textContent = '녹음 중지';
      els.recordTimer.textContent = '00:00';
      els.recordTimer.hidden = false;
      updateControlsState();
    });
  }

  function handleFileChange(ev) {
    const file = ev.target.files && ev.target.files[0];
    if (!file) return;

    if (!AudioMod.isSupportedAudioFile(file)) {
      ev.target.value = '';
      showError('지원하지 않는 파일 형식입니다. MP3 또는 WAV 오디오 파일을 선택해 주세요.');
      return;
    }

    loadAudioBlob(file, file.name, 0);
  }

  function handleDownload() {
    if (!state.hasResults) return;
    const { filename } = MarkdownMod.downloadMarkdown({
      title: els.meetingTitle.value,
      partner: els.partnerName.value,
      meetingDate: els.meetingDate.value,
      rows: state.rows,
      agreedText: els.agreedInput.value,
      openText: els.openInput.value,
    });
    els.footerFeedback.textContent = `저장됨: ${filename} (음성과 받아쓰기 전문 제외)`;
    els.footerFeedback.classList.add('is-saved');
  }

  function resetAll() {
    if (recorder && state.isRecording) {
      recorder.cancel();
    }
    state.isRecording = false;
    els.recordBtn.classList.remove('recording');
    els.recordBtnLabel.textContent = '녹음 시작';
    els.recordTimer.textContent = '00:00';
    els.recordTimer.hidden = true;

    els.meetingTitle.value = '';
    els.partnerName.value = '';
    els.meetingDate.value = '';

    els.fileInput.value = '';
    els.audioFileLabel.textContent = '선택된 음성이 없습니다';

    els.audioPlayer.pause();
    els.audioPlayer.removeAttribute('src');
    els.audioPlayer.load();
    revokeAudioUrl();

    state.audioBlob = null;
    state.audioName = '';
    state.audioDuration = 0;

    els.playerWrap.hidden = true;
    els.generatePromptWrap.hidden = false;
    els.nowPlayingLabel.textContent = '';

    clearError();
    clearStatus();
    clearResults();

    els.footerFeedback.textContent =
      '최종 수정한 표와 합의·확인 사항만 UTF-8 마크다운 파일로 저장됩니다. (음성과 원문 제외)';
    els.footerFeedback.classList.remove('is-saved');
    updateControlsState();
  }

  function openResetModal() {
    els.confirmModal.hidden = false;
    els.cancelResetBtn.focus();
  }

  function closeResetModal() {
    els.confirmModal.hidden = true;
  }

  function syncPlayingSegment() {
    if (!state.segments.length || els.audioPlayer.paused) return;
    const t = els.audioPlayer.currentTime;
    const activeIdx = state.segments.findIndex((seg) => t >= seg.start && t <= seg.end + 0.15);
    if (activeIdx !== -1 && activeIdx !== state.playingSegmentIdx) {
      state.playingSegmentIdx = activeIdx;
      const items = els.transcriptList.querySelectorAll('.segment-item');
      items.forEach((el, idx) => el.classList.toggle('is-playing', idx === activeIdx));
    }
  }

  function init() {
    cacheElements();

    els.recordBtn.addEventListener('click', handleRecordToggle);
    els.fileInput.addEventListener('change', handleFileChange);
    els.generateBtn.addEventListener('click', handleGenerate);
    els.generateBtnStandalone.addEventListener('click', handleGenerate);
    els.addRowBtn.addEventListener('click', addEmptyRow);
    els.playEvidenceBtn.addEventListener('click', () => {
      const row = getSelectedRow();
      if (row && row.evidence && row.evidence.length > 0) {
        playFromTime(row.startTime, `근거 구간 재생: ${AudioMod.formatTimestamp(row.startTime)}`);
      }
    });
    els.downloadBtn.addEventListener('click', handleDownload);
    els.resetBtn.addEventListener('click', openResetModal);
    els.cancelResetBtn.addEventListener('click', closeResetModal);
    els.confirmResetBtn.addEventListener('click', () => {
      closeResetModal();
      resetAll();
    });

    els.confirmModal.addEventListener('click', (ev) => {
      if (ev.target === els.confirmModal) closeResetModal();
    });

    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape' && !els.confirmModal.hidden) {
        closeResetModal();
      }
    });

    els.audioPlayer.addEventListener('timeupdate', syncPlayingSegment);
    els.audioPlayer.addEventListener('error', () => {
      if (state.audioUrl) {
        showError('오디오 재생을 준비할 수 없습니다. 파일이 손상되었는지 확인한 뒤 다른 MP3·WAV 파일로 시도해 주세요.');
      }
    });

    global.addEventListener('beforeunload', (ev) => {
      if (state.hasResults || state.audioBlob) {
        ev.preventDefault();
        ev.returnValue = '';
      }
    });

    updateControlsState();
  }

  document.addEventListener('DOMContentLoaded', init);
})(window);
