/* Live In-Chat Book-Spline Routine Flow, Hover Inspector & Floating Split Popover (LOOP-05).
 * Aligned directly on .turn's 7.75px book-spine; forks into parallel worktree spines and merges back.
 * Liquid Glass is reserved strictly for floating overlays (.rtn-hover-card, #splitComposerPopover). */
(() => {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const MAIN_SPINE_X = 7.75;
  const MANIFOLD_H = 26;

  const WORKTREE_SVG = '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M12.854 14.8542L14.854 12.8542C15.049 12.6592 15.049 12.3422 14.854 12.1472L12.854 10.1472C12.659 9.95223 12.342 9.95223 12.147 10.1472C11.952 10.3422 11.952 10.6592 12.147 10.8542L13.293 12.0002H8.5C8.225 12.0002 8 11.7752 8 11.5002V5.50023C8 5.22523 8.225 5.00023 8.5 5.00023H13.293L12.147 6.14623C12.049 6.24423 12.001 6.37223 12.001 6.50023C12.001 6.62823 12.05 6.75623 12.147 6.85423C12.342 7.04923 12.659 7.04923 12.854 6.85423L14.854 4.85423C15.049 4.65923 15.049 4.34223 14.854 4.14723L12.854 2.14723C12.659 1.95223 12.342 1.95223 12.147 2.14723C11.952 2.34223 11.952 2.65923 12.147 2.85423L13.293 4.00023H8.5C7.673 4.00023 7 4.67323 7 5.50023V8.00023H1.5C1.224 8.00023 1 8.22423 1 8.50023C1 8.77623 1.224 9.00023 1.5 9.00023H7V11.5002C7 12.3272 7.673 13.0002 8.5 13.0002H13.293L12.147 14.1462C12.049 14.2442 12.001 14.3722 12.001 14.5002C12.001 14.6282 12.05 14.7562 12.147 14.8542C12.342 15.0492 12.659 15.0492 12.854 14.8542Z"/></svg>';
  const SPLIT_SVG = '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" clip-rule="evenodd" d="M7 3.5C7 4.70948 6.14112 5.71836 5 5.94999V6.5C5 6.89782 5.15804 7.27936 5.43934 7.56066C5.72064 7.84196 6.10218 8 6.5 8H9.5C9.89782 8 10.2794 7.84196 10.5607 7.56066C10.842 7.27936 11 6.89782 11 6.5V5.94999C9.85888 5.71836 9 4.70948 9 3.5C9 2.11929 10.1193 1 11.5 1C12.8807 1 14 2.11929 14 3.5C14 4.70948 13.1411 5.71836 12 5.94999V6.5C12 7.16304 11.7366 7.79893 11.2678 8.26777C10.7989 8.73661 10.163 9 9.5 9H8.5V10.05C9.64112 10.2816 10.5 11.2905 10.5 12.5C10.5 13.8807 9.38071 15 8 15C6.61929 15 5.5 13.8807 5.5 12.5C5.5 11.2905 6.35888 10.2816 7.5 10.05V9H6.5C5.83696 9 5.20107 8.73661 4.73223 8.26777C4.26339 7.79893 4 7.16304 4 6.5V5.94999C2.85888 5.71836 2 4.70948 2 3.5C2 2.11929 3.11929 1 4.5 1C5.88071 1 7 2.11929 7 3.5ZM4.5 2C3.67157 2 3 2.67157 3 3.5C3 4.32843 3.67157 5 4.5 5C5.32843 5 6 4.32843 6 3.5C6 2.67157 5.32843 2 4.5 2ZM8 11C7.17157 11 6.5 11.6716 6.5 12.5C6.5 13.3284 7.17157 14 8 14C8.82843 14 9.5 13.3284 9.5 12.5C9.5 11.6716 8.82843 11 8 11ZM13 3.5C13 4.32843 12.3284 5 11.5 5C10.6716 5 10 4.32843 10 3.5C10 2.67157 10.6716 2 11.5 2C12.3284 2 13 2.67157 13 3.5Z"/></svg>';
  const MERGE_SVG = '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M11.5 5.99998C10.9265 6.00006 10.3704 6.19736 9.92505 6.55877C9.47971 6.92018 9.17217 7.42373 9.05402 7.98498C7.17202 7.85998 5.46602 6.96298 5.08102 5.93098C5.67998 5.78724 6.20478 5.42744 6.55479 4.92058C6.9048 4.41373 7.05538 3.7955 6.97763 3.18446C6.89989 2.57343 6.5993 2.0126 6.13352 1.60954C5.66774 1.20648 5.06956 0.989562 4.45369 1.00039C3.83782 1.01121 3.24763 1.24902 2.7963 1.6682C2.34497 2.08738 2.06428 2.65842 2.00806 3.27181C1.95184 3.8852 2.12404 4.49776 2.49165 4.992C2.85925 5.48624 3.39638 5.82737 4.00002 5.94998V10.05C3.393 10.1739 2.85361 10.5188 2.48642 11.0178C2.11923 11.5168 1.95041 12.1343 2.01268 12.7507C2.07495 13.3671 2.36387 13.9385 2.82344 14.3539C3.28301 14.7694 3.88048 14.9995 4.50002 14.9995C5.11956 14.9995 5.71703 14.7694 6.1766 14.3539C6.63616 13.9385 6.92509 13.3671 6.98736 12.7507C7.04963 12.1343 6.88081 11.5168 6.51362 11.0178C6.14643 10.5188 5.60704 10.1739 5.00002 10.05V7.46598C6.15462 8.38805 7.57188 8.92022 9.04802 8.98598C9.1401 9.4506 9.36227 9.8795 9.68867 10.2227C10.0151 10.566 10.4323 10.8094 10.8917 10.9248C11.3511 11.0401 11.8338 11.0225 12.2836 10.8741C12.7334 10.7257 13.1318 10.4526 13.4324 10.0865C13.733 9.72047 13.9234 9.27655 13.9815 8.80647C14.0395 8.33639 13.9629 7.85948 13.7604 7.43128C13.5579 7.00308 13.238 6.64122 12.8378 6.38782C12.4376 6.13442 11.9737 5.99992 11.5 5.99998ZM3.00002 3.49998C3.00002 3.20331 3.08799 2.9133 3.25282 2.66662C3.41764 2.41995 3.65191 2.22769 3.92599 2.11416C4.20008 2.00063 4.50168 1.97092 4.79265 2.0288C5.08363 2.08668 5.3509 2.22954 5.56068 2.43932C5.77046 2.6491 5.91332 2.91637 5.9712 3.20734C6.02908 3.49831 5.99937 3.79991 5.88584 4.074C5.77231 4.34809 5.58005 4.58236 5.33337 4.74718C5.0867 4.912 4.79669 4.99998 4.50002 4.99998C4.10219 4.99998 3.72066 4.84194 3.43936 4.56064C3.15805 4.27933 3.00002 3.8978 3.00002 3.49998ZM6.00002 12.5C6.00002 12.7966 5.91205 13.0867 5.74722 13.3333C5.5824 13.58 5.34813 13.7723 5.07404 13.8858C4.79996 13.9993 4.49836 14.029 4.20738 13.9712C3.91641 13.9133 3.64914 13.7704 3.43936 13.5606C3.22958 13.3509 3.08672 13.0836 3.02884 12.7926C2.97096 12.5016 3.00067 12.2 3.1142 11.926C3.22773 11.6519 3.41999 11.4176 3.66666 11.2528C3.91334 11.088 4.20335 11 4.50002 11C4.89784 11 5.27938 11.158 5.56068 11.4393C5.84198 11.7206 6.00002 12.1022 6.00002 12.5ZM11.5 9.99998C11.2033 9.99998 10.9133 9.91201 10.6667 9.74718C10.42 9.58236 10.2277 9.34809 10.1142 9.074C10.0007 8.79991 9.97096 8.49831 10.0288 8.20734C10.0867 7.91637 10.2296 7.6491 10.4394 7.43932C10.6491 7.22954 10.9164 7.08668 11.2074 7.0288C11.4984 6.97092 11.8 7.00063 12.074 7.11416C12.3481 7.22769 12.5824 7.41995 12.7472 7.66662C12.912 7.9133 13 8.20331 13 8.49998C13 8.8978 12.842 9.27933 12.5607 9.56064C12.2794 9.84194 11.8978 9.99998 11.5 9.99998Z"/></svg>';
  const GATE_SVG = '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M9.25 7.25C9.25 7.76258 8.94148 8.2031 8.5 8.39599V9.50358C8.5 9.77973 8.27614 10.0036 8 10.0036C7.72386 10.0036 7.5 9.77973 7.5 9.50358V8.39599C7.05852 8.2031 6.75 7.76258 6.75 7.25C6.75 6.55964 7.30964 6 8 6C8.69036 6 9.25 6.55964 9.25 7.25ZM7.14309 2.04175C6.78097 2.2883 6.21583 2.61563 5.42482 2.91681C4.6399 3.21566 3.90375 3.36204 3.36353 3.43333C3.09405 3.46889 2.87509 3.48554 2.72547 3.49331C2.6507 3.49719 2.5934 3.49885 2.55593 3.49954L2.50489 3.50003C2.37157 3.49872 2.24323 3.55072 2.14842 3.64449C2.05344 3.73841 2 3.86643 2 4V6.75508C2 9.40779 3.4013 11.8632 5.68525 13.2124L7.74707 14.4305C7.90399 14.5232 8.09891 14.5232 8.2558 14.4304L10.3162 13.2126C12.5993 11.8632 14 9.40823 14 6.7561V4C14 3.86598 13.9462 3.73757 13.8507 3.64358C13.7552 3.54964 13.626 3.49794 13.4921 3.50007L13.4421 3.49981C13.4048 3.49928 13.3478 3.49787 13.2735 3.49426C13.1246 3.48705 12.9066 3.47109 12.6384 3.43602C12.1006 3.36573 11.3679 3.21959 10.5869 2.91771C9.79733 2.61248 9.22913 2.28442 8.86335 2.03774C8.68039 1.91435 8.54795 1.81124 8.46371 1.74141C8.4256 1.70981 8.38768 1.6777 8.35191 1.64343C8.2576 1.55073 8.13037 1.49913 7.99807 1.50001C7.86585 1.50089 7.73916 1.55434 7.64611 1.64819L7.53744 1.74536C7.45475 1.81517 7.32423 1.91842 7.14309 2.04175ZM3 6.75508V4.47725C3.14066 4.46608 3.30705 4.44945 3.49436 4.42473C4.09055 4.34605 4.90577 4.18447 5.78065 3.85136C6.64943 3.52057 7.28362 3.15585 7.70588 2.86835C7.82102 2.78996 7.92034 2.71735 8.00434 2.65277C8.08878 2.71677 8.18861 2.78886 8.30421 2.86682C8.72757 3.15233 9.362 3.51631 10.2264 3.85045C11.0994 4.18794 11.9134 4.34976 12.5088 4.42759C12.6947 4.45189 12.86 4.46809 13 4.47888V6.7561C13 9.05461 11.7861 11.1822 9.80736 12.3518L8.00133 13.4192L6.19388 12.3515C4.21446 11.1821 3 9.0541 3 6.75508Z"/></svg>';
  const AGENTS_SVG = '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M6.00195 4.00002C6.00195 2.89655 6.89649 2.00201 7.99995 2.00201C9.10342 2.00201 9.99796 2.89655 9.99796 4.00002C9.99796 5.10348 9.10342 5.99802 7.99995 5.99802C6.89649 5.99802 6.00195 5.10348 6.00195 4.00002ZM7.99995 3.00201C7.44877 3.00201 7.00195 3.44883 7.00195 4.00002C7.00195 4.5512 7.44877 4.99802 7.99995 4.99802C8.55114 4.99802 8.99796 4.5512 8.99796 4.00002C8.99796 3.44883 8.55114 3.00201 7.99995 3.00201ZM11 4.5C11 3.67157 11.6716 3 12.5 3C13.3284 3 14 3.67157 14 4.5C14 5.32843 13.3284 6 12.5 6C11.6716 6 11 5.32843 11 4.5ZM12.5 4C12.2239 4 12 4.22386 12 4.5C12 4.77614 12.2239 5 12.5 5C12.7761 5 13 4.77614 13 4.5C13 4.22386 12.7761 4 12.5 4ZM3.5 3C2.67157 3 2 3.67157 2 4.5C2 5.32843 2.67157 6 3.5 6C4.32843 6 5 5.32843 5 4.5C5 3.67157 4.32843 3 3.5 3ZM3 4.5C3 4.22386 3.22386 4 3.5 4C3.77614 4 4 4.22386 4 4.5C4 4.77614 3.77614 5 3.5 5C3.22386 5 3 4.77614 3 4.5ZM4.26756 6.99969C4.09739 7.29387 4 7.63541 4 7.99969L2 7.99969V10.5C2 11.3285 2.67157 12 3.5 12C3.71194 12 3.91361 11.9561 4.09639 11.8768C4.1705 12.2082 4.28572 12.524 4.43643 12.8187C4.14721 12.9356 3.83112 13 3.5 13C2.11929 13 1 11.8807 1 10.5V7.99969C1 7.44741 1.44772 6.99969 2 6.99969H4.26756ZM11.5636 12.8187C11.8528 12.9356 12.1689 13 12.5 13C13.8807 13 15 11.8807 15 10.5V7.99969C15 7.44741 14.5523 6.99969 14 6.99969H11.7324C11.9026 7.29387 12 7.63541 12 7.9997L14 7.99969V10.5C14 11.3285 13.3284 12 12.5 12C12.2881 12 12.0864 11.9561 11.9036 11.8768C11.8295 12.2082 11.7143 12.524 11.5636 12.8187ZM6 6.99969C5.44772 6.99969 5 7.44741 5 7.99969V11C5 12.6569 6.34315 14 8 14C9.65685 14 11 12.6569 11 11V7.99969C11 7.44741 10.5523 6.99969 10 6.99969H6ZM6 7.99969L10 7.99969V11C10 12.1046 9.10457 13 8 13C6.89543 13 6 12.1046 6 11V7.99969Z"/></svg>';
  const STEER_SVG = '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" clip-rule="evenodd" d="M6.47854 5.13086C5.61226 4.68207 4.68182 5.61251 5.13063 6.47879L6.11941 8.38733C6.45099 9.02734 6.97209 9.54937 7.61152 9.88209L9.53337 10.8821C10.4005 11.3334 11.3333 10.4005 10.882 9.53339L9.88189 7.61161C9.54916 6.97225 9.02715 6.4512 8.38717 6.11965L6.47854 5.13086ZM6.01854 6.01877L7.92717 7.00757C8.3843 7.24439 8.75716 7.61657 8.99483 8.07325L9.99496 9.99504L8.07311 8.995C7.61638 8.75735 7.24417 8.38447 7.00732 7.92731L6.01854 6.01877Z"/><path fill-rule="evenodd" clip-rule="evenodd" d="M1 8.00049C1 4.1345 4.13401 1.00049 8 1.00049C11.866 1.00049 15 4.1345 15 8.00049C15 11.8665 11.866 15.0005 8 15.0005C4.13401 15.0005 1 11.8665 1 8.00049ZM8 2.00049C4.68629 2.00049 2 4.68678 2 8.00049C2 11.3142 4.68629 14.0005 8 14.0005C11.3137 14.0005 14 11.3142 14 8.00049C14 4.68678 11.3137 2.00049 8 2.00049Z"/></svg>';
  const HANDOFF_SVG = '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M11.3536 1.64645C11.1583 1.45118 10.8417 1.45118 10.6464 1.64645C10.4512 1.84171 10.4512 2.15829 10.6464 2.35355L12.2929 4H2.5C2.22386 4 2 4.22386 2 4.5C2 4.77614 2.22386 5 2.5 5H12.2929L10.6464 6.64645C10.4512 6.84171 10.4512 7.15829 10.6464 7.35355C10.8417 7.54882 11.1583 7.54882 11.3536 7.35355L13.8536 4.85355C14.0488 4.65829 14.0488 4.34171 13.8536 4.14645L11.3536 1.64645ZM5.35355 9.35355C5.54882 9.15829 5.54882 8.84171 5.35355 8.64645C5.15829 8.45118 4.84171 8.45118 4.64645 8.64645L2.14645 11.1464C1.95118 11.3417 1.95118 11.6583 2.14645 11.8536L4.64645 14.3536C4.84171 14.5488 5.15829 14.5488 5.35355 14.3536C5.54882 14.1583 5.54882 13.8417 5.35355 13.6464L3.70711 12H13.5C13.7761 12 14 11.7761 14 11.5C14 11.2239 13.7761 11 13.5 11H3.70711L5.35355 9.35355Z"/></svg>';
  const SUPERVISOR_SVG = '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M9.342 4.53549C9.597 4.17049 9.75 3.72849 9.75 3.25049C9.75 2.00949 8.74 1.00049 7.5 1.00049C6.26 1.00049 5.25 2.00949 5.25 3.25049C5.25 3.72849 5.402 4.17049 5.658 4.53549C4.719 4.69949 4 5.51549 4 6.50049V9.50049C4 10.0515 4.448 10.5005 5 10.5005V13.5005C5 14.3275 5.673 15.0005 6.5 15.0005H8.5C9.327 15.0005 10 14.3275 10 13.5005V10.5005C10.552 10.5005 11 10.0515 11 9.50049V6.50049C11 5.51449 10.282 4.69849 9.342 4.53549ZM7.5 2.00049C8.189 2.00049 8.75 2.56149 8.75 3.25049C8.75 3.93949 8.189 4.50049 7.5 4.50049C6.811 4.50049 6.25 3.93949 6.25 3.25049C6.25 2.56149 6.811 2.00049 7.5 2.00049ZM10 9.50049H9V13.5005C9 13.7765 8.775 14.0005 8.5 14.0005H8V11.0005C8 10.7245 7.776 10.5005 7.5 10.5005C7.224 10.5005 7 10.7245 7 11.0005V14.0005H6.5C6.225 14.0005 6 13.7765 6 13.5005V9.50049H5V6.50049C5 5.94949 5.448 5.50049 6 5.50049H9C9.552 5.50049 10 5.94949 10 6.50049V9.50049Z"/></svg>';
  const PREVIEW_KIND_LABELS = { cad: 'CAD', pcb: 'PCB', web: 'WEB', video: 'VID', test: 'TEST' };

  const TERMINAL_STATUSES = new Set(['done', 'failed', 'cancelled', 'capped']);

  const STATUS_LABELS = {
    pending: 'Pending',
    awaiting_gate_trust: 'Awaiting approval',
    running: 'Running',
    verifying: 'Verifying',
    queued: 'Queued',
    paused: 'Paused',
    waiting_conflict: 'Merge conflict',
    waiting_quota: 'Waiting for quota',
    done: 'Done',
    merged: 'Merged',
    failed: 'Failed',
    conflict: 'Conflict',
    cancelled: 'Cancelled',
    capped: 'Cap reached',
  };

  function statusTone(status) {
    if (status === 'done' || status === 'merged') return 'ok';
    if (status === 'running' || status === 'verifying' || status === 'queued') return 'run';
    if (status === 'failed' || status === 'conflict') return 'err';
    if (status === 'paused' || status === 'waiting_conflict' || status === 'waiting_quota' || status === 'awaiting_gate_trust') return 'warn';
    return 'muted';
  }

  function inferAgent(model) {
    const m = String(model || '').toLowerCase();
    if (!m || m === 'auto') return 'auto';
    if (m.startsWith('gemini:') || m.includes('gemini')) return 'gemini';
    if (m.includes('claude') || m.includes('opus') || m.includes('sonnet') || m.includes('haiku') || m.includes('fable')) return 'claude';
    if (m.includes('gpt') || m.includes('codex') || m.includes('o3') || m.includes('o4')) return 'codex';
    return 'auto';
  }

  function shortModel(model) {
    if (!model || model === 'auto') return 'Auto';
    return String(model)
      .replace(/^(?:gemini|claude|codex|copilot):/i, '')
      .replace(/(\d)-(\d)/g, '$1.$2')
      .replace(/^claude-/i, 'Claude ')
      .replace(/^gpt-/i, 'GPT ')
      .replace(/^gemini-/i, 'Gemini ')
      .replace(/[-_]+/g, ' ')
      .replace(/\b([a-z])/g, (ch) => ch.toUpperCase())
      .replace(/\bGpt\b/g, 'GPT')
      .slice(0, 26);
  }

  const LANE_TOOLS: Array<[RegExp, string, string]> = [
    [/(?:^|_)(?:bash|shell|command|exec|run_command|terminal)$/, 'Running command', 'shell'],
    [/(?:^|_)(?:edit_file|write_file|replace|patch|edit)$/, 'Editing', 'edit'],
    [/(?:^|_)(?:read_file|view_file|read)$/, 'Reading', 'read'],
    [/(?:^|_)(?:grep|search|find|rg|glob)$/, 'Searching', 'search'],
  ];
  /** What a lane is doing, in words and as a <dot-matrix> activity. */
  function laneActivity(lane) {
    if (lane.status === 'verifying') return { label: 'Verifying', activity: 'test' };
    if (lane.status === 'queued') return { label: 'Queued', activity: 'waiting' };
    const tool = String(lane.currentTool || '').trim();
    if (!tool) return { label: 'Thinking', activity: 'working' };
    const known = LANE_TOOLS.find(([pattern]) => pattern.test(tool.toLowerCase()));
    return known ? { label: known[1], activity: known[2] }
      : { label: tool.replace(/[_-]+/g, ' ').replace(/^\w/, (ch) => ch.toUpperCase()), activity: 'other' };
  }
  /** A lane's state: the moving sign while it works, a still dot otherwise. */
  function laneMark(lane) {
    const tone = statusTone(lane.status);
    const mark = document.createElement(tone === 'run' ? 'dot-matrix' : 'span');
    mark.className = tone === 'run' ? 'rtn-spinner' : `rtn-dot is-${tone}`;
    if (tone === 'run') mark.setAttribute('activity', laneActivity(lane).activity);
    return mark;
  }

  function formatDuration(ms) {
    if (!Number.isFinite(ms) || ms < 0) return '';
    if (ms < 1000) return `${Math.round(ms)}ms`;
    const s = ms / 1000;
    if (s < 60) return `${s.toFixed(1)}s`;
    const m = Math.floor(s / 60);
    return `${m}m ${Math.round(s % 60)}s`;
  }

  /** Splits noisy leading `PATH="..." ` / `export PATH=... && ` prefixes from gate commands for clean display. */
  function formatGateCommand(raw) {
    const str = String(raw || '').trim();
    const m = str.match(/^(?:(?:export\s+)?PATH=(?:"[^"]*"|'[^']*'|[^\s;]+)\s*(?:&&\s*)?)+(.+)$/);
    if (m && m[1].trim()) {
      return { envPrefix: str.slice(0, str.length - m[1].length).trim(), cmd: m[1].trim(), raw: str };
    }
    return { envPrefix: '', cmd: str, raw: str };
  }

  function maxInlineColsForWidth(width) {
    if (width >= 720) return 4;
    if (width >= 440) return 3;
    return 2;
  }

  /** Ranks lanes so active/failed ones always stay visible inline when scaling to 20+ parallel worktrees. */
  function partitionLanesForScale(laneDefs, run, maxCols) {
    if (laneDefs.length <= maxCols) return { inline: laneDefs, overflow: [] };
    const keepCount = Math.max(1, maxCols - 1);
    const rank = (def) => {
      const st = run.lanes?.[def.id]?.status || 'pending';
      if (st === 'failed' || st === 'conflict') return 0;
      if (st === 'running' || st === 'verifying') return 1;
      if (st === 'paused') return 2;
      if (st === 'pending' || st === 'queued') return 3;
      return 4;
    };
    const indexed = laneDefs.map((def, idx) => ({ def, idx, r: rank(def) }));
    const chosen = new Set(
      [...indexed]
        .sort((a, b) => a.r - b.r || a.idx - b.idx)
        .slice(0, keepCount)
        .map((x) => x.idx),
    );
    const inline = [];
    const overflow = [];
    for (const item of indexed) {
      if (chosen.has(item.idx)) inline.push(item.def);
      else overflow.push(item.def);
    }
    return { inline, overflow };
  }

  function svgEl(tag, attrs = {}) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    return el;
  }

  window.createRoutineUI = function createRoutineUI({
    vscode,
    transcriptEl,
    onActiveChange,
    onRunSnapshot,
    onOpenAgents,
    isChatBusy,
  }) {
    const runs = new Map(); // runId -> RoutineRun
    const expandedLogs = new Set(); // `${runId}:${stepId}:${cmdIdx}`
    const expandedOverflows = new Set(); // `${runId}:${stepId}`
    let currentChatId = null;

    // Shared ResizeObserver keeps SVG fork/merge manifolds aligned pixel-perfectly to lane spines.
    const observedCards = new WeakSet();
    let resizeRaf = null;
    const resizeObserver = typeof ResizeObserver === 'function'
      ? new ResizeObserver((entries) => {
          if (resizeRaf !== null) return;
          resizeRaf = requestAnimationFrame(() => {
            resizeRaf = null;
            for (const entry of entries) {
              const card = entry.target as HTMLElement;
              if (!card?.isConnected) continue;
              const runId = card.dataset.runId;
              const nextCap = maxInlineColsForWidth(card.clientWidth || 640);
              if (Number(card.dataset.inlineCap) !== nextCap && runId && runs.has(runId)) {
                renderCardContents(card, runs.get(runId));
              } else {
                syncCardManifolds(card);
              }
            }
          });
        })
      : null;

    // Return-to-parent breadcrumb shown when viewing a worker lane chat.
    const breadcrumbEl = document.createElement('div');
    breadcrumbEl.className = 'routine-breadcrumb';
    breadcrumbEl.hidden = true;

    // Shared floating Liquid Glass hover inspector for worktree lanes.
    const hoverCard = document.createElement('div');
    hoverCard.className = 'rtn-hover-card';
    hoverCard.setAttribute('role', 'tooltip');
    hoverCard.hidden = true;
    document.body.appendChild(hoverCard);

    let hoverShowTimer = null;
    let hoverHideTimer = null;
    let hoverTargetEl = null;

    function hideHoverCard(immediate = false) {
      clearTimeout(hoverShowTimer);
      clearTimeout(hoverHideTimer);
      if (immediate) {
        hoverCard.hidden = true;
        hoverTargetEl = null;
        return;
      }
      hoverHideTimer = setTimeout(() => {
        hoverCard.hidden = true;
        hoverTargetEl = null;
      }, 170);
    }

    hoverCard.addEventListener('mouseenter', () => clearTimeout(hoverHideTimer));
    hoverCard.addEventListener('mouseleave', () => hideHoverCard(false));

    // Floating Liquid Glass popover for 1-click Steer Lane & Pass Context -> Sibling Lane (ORCH-01).
    const orchPopover = document.createElement('div');
    orchPopover.className = 'rtn-orch-popover';
    orchPopover.setAttribute('role', 'dialog');
    orchPopover.hidden = true;
    document.body.appendChild(orchPopover);
    let orchReturnFocus = null;

    function closeOrchPopover(restoreFocus = false) {
      if (orchPopover.hidden) return;
      orchPopover.hidden = true;
      orchPopover.replaceChildren();
      if (restoreFocus && orchReturnFocus?.isConnected) orchReturnFocus.focus({ preventScroll: true });
      orchReturnFocus = null;
    }

    document.addEventListener('pointerdown', (event) => {
      const target = event.target as Element | null;
      if (!orchPopover.hidden && !orchPopover.contains(target) && !target?.closest?.('.rtn-orch-trigger')) {
        closeOrchPopover(false);
      }
      if (!hoverCard.hidden && !hoverCard.contains(target)) {
        hideHoverCard(true);
      }
    });
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      if (!orchPopover.hidden) {
        const ownerModal = orchPopover.closest('.fs-modal');
        if (ownerModal?.hasAttribute('hidden')) {
          closeOrchPopover(false);
        } else {
          event.preventDefault();
          event.stopImmediatePropagation();
          closeOrchPopover(true);
        }
      }
      if (!hoverCard.hidden) hideHoverCard(true);
    }, true);

    function positionOrchPopover(anchor) {
      if (!anchor?.isConnected) return;
      const pad = 10;
      const rect = anchor.getBoundingClientRect();
      const w = orchPopover.offsetWidth || 288;
      const h = orchPopover.offsetHeight || 168;
      const left = Math.max(pad, Math.min(rect.left, window.innerWidth - w - pad));
      const spaceBelow = window.innerHeight - rect.bottom - pad;
      const top = spaceBelow >= h + 8 ? rect.bottom + 6 : Math.max(pad, rect.top - h - 6);
      orchPopover.style.left = `${Math.round(left)}px`;
      orchPopover.style.top = `${Math.round(top)}px`;
    }

    function openSteerPopover(anchor, run, lane) {
      hideHoverCard(true);
      (anchor.closest('#agentsModal') || document.body).appendChild(orchPopover);
      orchReturnFocus = anchor;
      orchPopover.replaceChildren();
      orchPopover.setAttribute('aria-label', `Steer ${lane.title || lane.id}`);

      const head = document.createElement('div');
      head.className = 'rtn-orch-head';
      head.innerHTML = `${STEER_SVG}<span class="rtn-orch-title"></span>`;
      head.querySelector('.rtn-orch-title').textContent = `Steer ${lane.title || lane.id}`;

      const input = document.createElement('textarea');
      input.className = 'rtn-orch-input';
      input.rows = 2;
      input.placeholder = 'Send a live course-correction to this lane…';
      input.setAttribute('aria-label', 'Steering instruction');

      const foot = document.createElement('div');
      foot.className = 'rtn-orch-foot';
      const intLabel = document.createElement('label');
      intLabel.className = 'rtn-orch-check';
      const intCb = document.createElement('input');
      intCb.type = 'checkbox';
      intLabel.append(intCb, document.createTextNode('Interrupt step'));

      const btns = document.createElement('div');
      btns.className = 'rtn-orch-btns';
      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'rtn-mini';
      cancelBtn.textContent = 'Cancel';
      cancelBtn.addEventListener('click', () => closeOrchPopover(true));

      const sendBtn = document.createElement('button');
      sendBtn.type = 'button';
      sendBtn.className = 'rtn-mini is-accent';
      sendBtn.textContent = 'Steer lane';
      const submit = () => {
        const prompt = input.value.trim();
        if (!prompt) { input.focus(); return; }
        postAction('steerLane', { runId: run.runId, laneId: lane.id, prompt, interrupt: intCb.checked });
        closeOrchPopover(true);
      };
      sendBtn.addEventListener('click', submit);
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); }
      });

      btns.append(cancelBtn, sendBtn);
      foot.append(intLabel, btns);
      orchPopover.append(head, input, foot);
      orchPopover.hidden = false;
      positionOrchPopover(anchor);
      input.focus();
    }

    function openHandoffPopover(anchor, run, lane, siblingLanes) {
      hideHoverCard(true);
      (anchor.closest('#agentsModal') || document.body).appendChild(orchPopover);
      if (!siblingLanes.length) return;
      orchReturnFocus = anchor;
      orchPopover.replaceChildren();
      orchPopover.setAttribute('aria-label', `Pass context from ${lane.title || lane.id}`);

      const head = document.createElement('div');
      head.className = 'rtn-orch-head';
      head.innerHTML = `${HANDOFF_SVG}<span class="rtn-orch-title"></span>`;
      head.querySelector('.rtn-orch-title').textContent = `Pass context from ${lane.title || lane.id}`;

      let selectedTarget = siblingLanes[0].id;
      const targetsWrap = document.createElement('div');
      targetsWrap.className = 'rtn-orch-targets';
      targetsWrap.setAttribute('role', 'radiogroup');
      targetsWrap.setAttribute('aria-label', 'Target lane');
      for (const sib of siblingLanes) {
        const pill = document.createElement('button');
        pill.type = 'button';
        pill.className = `rtn-orch-target${sib.id === selectedTarget ? ' is-selected' : ''}`;
        pill.dataset.targetLane = sib.id;
        pill.setAttribute('role', 'radio');
        pill.setAttribute('aria-checked', String(sib.id === selectedTarget));
        pill.textContent = sib.title || sib.id;
        pill.addEventListener('click', () => {
          selectedTarget = sib.id;
          for (const b of targetsWrap.children) {
            const on = (b as HTMLElement).dataset.targetLane === selectedTarget;
            b.classList.toggle('is-selected', on);
            b.setAttribute('aria-checked', String(on));
          }
        });
        targetsWrap.appendChild(pill);
      }

      const noteInput = document.createElement('input');
      noteInput.type = 'text';
      noteInput.className = 'rtn-orch-note';
      noteInput.placeholder = 'Optional note (e.g. hole pitch changed to 42mm)…';
      noteInput.setAttribute('aria-label', 'Handoff note');

      const foot = document.createElement('div');
      foot.className = 'rtn-orch-foot';
      const hint = document.createElement('span');
      hint.className = 'rtn-orch-hint';
      hint.textContent = lane.preview ? 'Includes latest preview + diff' : 'Includes summary + files';
      const btns = document.createElement('div');
      btns.className = 'rtn-orch-btns';
      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'rtn-mini';
      cancelBtn.textContent = 'Cancel';
      cancelBtn.addEventListener('click', () => closeOrchPopover(true));
      const sendBtn = document.createElement('button');
      sendBtn.type = 'button';
      sendBtn.className = 'rtn-mini is-accent';
      sendBtn.textContent = 'Pass context';
      const submit = () => {
        postAction('handoffLane', { runId: run.runId, fromLaneId: lane.id, toLaneId: selectedTarget, note: noteInput.value.trim() });
        closeOrchPopover(true);
      };
      sendBtn.addEventListener('click', submit);
      noteInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
      btns.append(cancelBtn, sendBtn);
      foot.append(hint, btns);
      orchPopover.append(head, targetsWrap, noteInput, foot);
      orchPopover.hidden = false;
      positionOrchPopover(anchor);
      noteInput.focus();
    }

    function positionHoverCard(anchor) {
      if (!anchor?.isConnected) return;
      const pad = 10;
      const rect = anchor.getBoundingClientRect();
      const w = hoverCard.offsetWidth || 280;
      const h = hoverCard.offsetHeight || 140;
      const left = Math.max(pad, Math.min(rect.left, window.innerWidth - w - pad));
      const spaceBelow = window.innerHeight - rect.bottom - pad;
      const top = spaceBelow >= h + 8
        ? rect.bottom + 6
        : Math.max(pad, rect.top - h - 6);
      hoverCard.style.left = `${Math.round(left)}px`;
      hoverCard.style.top = `${Math.round(top)}px`;
    }

    function showLaneHoverCard(anchor, run, step, laneDef, lane) {
      if (Number(document.body.dataset.detailLevel || 3) < 4) return;
      clearTimeout(hoverHideTimer);
      clearTimeout(hoverShowTimer);
      hoverShowTimer = setTimeout(() => {
        if (!anchor?.isConnected) return;
        hoverTargetEl = anchor;
        hoverCard.replaceChildren();

        const head = document.createElement('div');
        head.className = 'rtn-hover-head';
        const dot = laneMark(lane);
        const title = document.createElement('span');
        title.className = 'rtn-hover-title';
        title.textContent = lane.title || lane.id;
        const st = document.createElement('span');
        st.className = `rtn-status is-${statusTone(lane.status)}`;
        st.textContent = STATUS_LABELS[lane.status] || lane.status;
        head.append(dot, title, st);

        const meta = document.createElement('div');
        meta.className = 'rtn-hover-meta';
        const modelLine = document.createElement('div');
        modelLine.textContent = `Model: ${shortModel(lane.model || laneDef.model || run.routine?.defaults?.model)}`;
        meta.appendChild(modelLine);
        if (lane.currentTool && lane.status === 'running') {
          const toolLine = document.createElement('div');
          toolLine.textContent = `Active tool: ${lane.currentTool}`;
          meta.appendChild(toolLine);
        }
        if (lane.worktree?.branch) {
          const brLine = document.createElement('div');
          brLine.className = 'rtn-hover-mono';
          brLine.textContent = `Worktree: ${lane.worktree.branch}`;
          meta.appendChild(brLine);
        }
        if (lane.worktree?.path) {
          const pLine = document.createElement('div');
          pLine.className = 'rtn-hover-mono';
          pLine.textContent = lane.worktree.path;
          meta.appendChild(pLine);
        }
        if (laneDef.allow?.length) {
          const allowLine = document.createElement('div');
          allowLine.className = 'rtn-hover-mono';
          allowLine.textContent = `Scope: ${laneDef.allow.join(', ')}`;
          meta.appendChild(allowLine);
        }
        hoverCard.append(head, meta);

        if (lane.changedFiles?.length) {
          const filesEl = document.createElement('div');
          filesEl.className = 'rtn-hover-files';
          const shown = lane.changedFiles.slice(0, 4);
          for (const file of shown) {
            const row = document.createElement('div');
            row.textContent = file;
            filesEl.appendChild(row);
          }
          if (lane.changedFiles.length > shown.length) {
            const more = document.createElement('div');
            more.textContent = `+${lane.changedFiles.length - shown.length} more files`;
            filesEl.appendChild(more);
          }
          hoverCard.appendChild(filesEl);
        }

        if (lane.violations?.length || lane.error) {
          const err = document.createElement('div');
          err.className = 'rtn-lane-err';
          err.textContent = lane.violations?.length ? lane.violations.join('; ') : lane.error;
          hoverCard.appendChild(err);
        }

        hoverCard.hidden = false;
        positionHoverCard(anchor);
      }, 150);
    }

    function postAction(action, extra = {}) {
      vscode.postMessage({ type: 'routineAction', action, ...extra });
    }

    function activeRunFor(chatId) {
      if (!chatId) return null;
      let fallback = null;
      for (const run of runs.values()) {
        if (run.parentChatId !== chatId) continue;
        if (!TERMINAL_STATUSES.has(run.status)) return run;
        if (!fallback || Date.parse(run.updatedAt || '') > Date.parse(fallback.updatedAt || '')) fallback = run;
      }
      return fallback && !TERMINAL_STATUSES.has(fallback.status) ? fallback : null;
    }

    function laneContextFor(chatId: string | null): { run: any; lane: any } | null {
      if (!chatId) return null;
      for (const run of runs.values()) {
        if (run.parentChatId === chatId) continue;
        for (const lane of Object.values(run.lanes || {}) as any[]) {
          if (lane.chatId === chatId) return { run, lane };
        }
      }
      return null;
    }

    function syncBreadcrumb() {
      const ctx = laneContextFor(currentChatId);
      if (!ctx) {
        breadcrumbEl.hidden = true;
        if (breadcrumbEl.isConnected) breadcrumbEl.remove();
        return;
      }
      breadcrumbEl.replaceChildren();
      const backBtn = document.createElement('button');
      backBtn.type = 'button';
      backBtn.className = 'rtn-btn is-accent';
      backBtn.textContent = `← Back to ${ctx.run.title}`;
      backBtn.addEventListener('click', () => vscode.postMessage({ type: 'restoreChat', id: ctx.run.parentChatId }));
      const meta = document.createElement('span');
      meta.className = 'routine-breadcrumb-meta';
      meta.textContent = `Worktree ${ctx.lane.id} · ${STATUS_LABELS[ctx.lane.status] || ctx.lane.status}`;
      breadcrumbEl.append(backBtn, meta);
      breadcrumbEl.hidden = false;
      if (transcriptEl && transcriptEl.firstChild !== breadcrumbEl) {
        transcriptEl.prepend(breadcrumbEl);
      }
    }

    function buildGateTrustNotice(run) {
      const box = document.createElement('div');
      box.className = 'rtn-spine-notice is-warn';

      const gateCommands = [];
      for (const step of (run.routine?.steps || []).filter((s) => s.kind === 'gate')) {
        for (const cmd of step.commands || []) gateCommands.push(cmd);
      }

      const head = document.createElement('div');
      head.className = 'rtn-banner-head';
      const title = document.createElement('span');
      title.className = 'rtn-banner-title';
      title.textContent = 'Approve gate commands';
      const sub = document.createElement('span');
      sub.className = 'rtn-banner-sub';
      sub.textContent = `${gateCommands.length} command${gateCommands.length === 1 ? '' : 's'}`;
      head.append(title, sub);

      const list = document.createElement('div');
      list.className = 'rtn-trust-cmds';
      for (const rawCmd of gateCommands) {
        const parsed = formatGateCommand(rawCmd);
        const row = document.createElement('code');
        row.className = 'rtn-trust-cmd';
        row.title = parsed.raw;
        const prompt = document.createElement('span');
        prompt.className = 'rtn-trust-prompt';
        prompt.textContent = '$';
        row.appendChild(prompt);
        if (parsed.envPrefix) {
          const envBadge = document.createElement('span');
          envBadge.className = 'rtn-trust-env';
          envBadge.textContent = 'PATH';
          envBadge.title = parsed.envPrefix;
          row.appendChild(envBadge);
        }
        const text = document.createElement('span');
        text.className = 'rtn-trust-text';
        text.textContent = parsed.cmd;
        row.appendChild(text);
        list.appendChild(row);
      }

      const controls = document.createElement('div');
      controls.className = 'rtn-banner-actions';

      const approveBtn = document.createElement('button');
      approveBtn.type = 'button';
      approveBtn.className = 'rtn-btn is-accent';
      approveBtn.textContent = 'Approve & Run';

      const rejectBtn = document.createElement('button');
      rejectBtn.type = 'button';
      rejectBtn.className = 'rtn-btn is-danger';
      rejectBtn.textContent = 'Decline';
      rejectBtn.addEventListener('click', () => postAction('rejectTrust', { runId: run.runId }));

      const rememberLabel = document.createElement('label');
      rememberLabel.className = 'rtn-check';
      const rememberCb = document.createElement('input');
      rememberCb.type = 'checkbox';
      rememberLabel.append(rememberCb, document.createTextNode('Always trust'));

      approveBtn.addEventListener('click', () => postAction('approveTrust', { runId: run.runId, rememberTrust: rememberCb.checked }));

      controls.append(approveBtn, rejectBtn, rememberLabel);
      box.append(head, list, controls);
      return box;
    }

    function buildConflictNotice(run) {
      const c = run.conflict;
      const box = document.createElement('div');
      box.className = 'rtn-spine-notice is-err';

      const head = document.createElement('div');
      head.className = 'rtn-banner-title';
      head.textContent = `Merge conflict on "${c.laneId}" (${c.branch || 'branch'})`;

      const detail = document.createElement('div');
      detail.className = 'rtn-banner-detail';
      detail.textContent = c.files?.length
        ? `Conflicted files: ${c.files.join(', ')}`
        : (c.message || 'Resolve the conflict in staging or the lane branch, then retry.');

      const actions = document.createElement('div');
      actions.className = 'rtn-banner-actions';
      const autoBtn = document.createElement('button');
      autoBtn.type = 'button';
      autoBtn.className = 'rtn-btn is-accent';
      autoBtn.textContent = 'Auto-resolve (AI)';
      autoBtn.addEventListener('click', () => postAction('autoResolveConflict', { runId: run.runId }));

      const resolvedBtn = document.createElement('button');
      resolvedBtn.type = 'button';
      resolvedBtn.className = 'rtn-btn';
      resolvedBtn.textContent = 'Resolved · Retry merge';
      resolvedBtn.addEventListener('click', () => postAction('conflictResolved', { runId: run.runId }));

      const openLane = document.createElement('button');
      openLane.type = 'button';
      openLane.className = 'rtn-btn';
      openLane.textContent = 'Open lane';
      openLane.addEventListener('click', () => postAction('focusLane', { runId: run.runId, laneId: c.laneId }));

      const openStg = document.createElement('button');
      openStg.type = 'button';
      openStg.className = 'rtn-btn';
      openStg.textContent = 'Open staging';
      openStg.addEventListener('click', () => postAction('openStaging', { runId: run.runId }));

      const skipBtn = document.createElement('button');
      skipBtn.type = 'button';
      skipBtn.className = 'rtn-btn is-danger';
      skipBtn.textContent = 'Skip';
      skipBtn.addEventListener('click', () => postAction('skip', { runId: run.runId }));

      actions.append(autoBtn, resolvedBtn, openLane, openStg, skipBtn);
      box.append(head, detail, actions);
      return box;
    }

    /** Renders a single parallel worktree column hanging off its own vertical book-spine. */
    function buildLaneColumn(run, step, laneDef) {
      const lane = run.lanes?.[laneDef.id] || { id: laneDef.id, title: laneDef.title, status: 'pending' };
      const tone = statusTone(lane.status);
      const modelId = lane.model || laneDef.model || run.routine?.defaults?.model;
      const agent = inferAgent(modelId);

      const col = document.createElement('div');
      col.className = `rtn-lane-col is-${tone}`;
      col.dataset.laneId = lane.id;
      col.dataset.agent = agent;
      col.dataset.tone = tone;

      const spine = document.createElement('span');
      spine.className = `rtn-lane-spine is-${tone}`;
      spine.setAttribute('aria-hidden', 'true');

      const node = document.createElement('span');
      node.className = 'rtn-lane-node';
      node.setAttribute('aria-hidden', 'true');

      const trigger = document.createElement('button');
      trigger.type = 'button';
      trigger.className = 'rtn-lane-trigger';
      trigger.setAttribute('aria-label', `${lane.title || lane.id} · ${shortModel(modelId)} · ${STATUS_LABELS[lane.status] || lane.status}`);
      trigger.addEventListener('click', () => {
        hideHoverCard(true);
        if (Number(document.body.dataset.detailLevel || 3) < 3 && typeof onOpenAgents === 'function') onOpenAgents(run.runId, lane.id);
        else postAction('focusLane', { runId: run.runId, laneId: lane.id });
      });

      const titleRow = document.createElement('div');
      titleRow.className = 'rtn-lane-title-row';
      const wtIcon = document.createElement('span');
      wtIcon.className = 'rtn-lane-wt-icon';
      wtIcon.innerHTML = WORKTREE_SVG;
      const titleEl = document.createElement('span');
      titleEl.className = 'rtn-lane-title';
      titleEl.textContent = lane.title || lane.id;
      const plain = document.createElement('span');
      plain.className = 'rtn-lane-plain';
      plain.textContent = STATUS_LABELS[lane.status] || lane.status;
      titleRow.append(wtIcon, titleEl, plain);

      const modelEl = document.createElement('div');
      modelEl.className = 'rtn-lane-model';
      const providerSvg = window.AGENT_ICONS?.[agent];
      if (providerSvg) {
        const mIcon = document.createElement('span');
        mIcon.className = 'rtn-lane-model-icon';
        mIcon.setAttribute('aria-hidden', 'true');
        mIcon.innerHTML = providerSvg;
        modelEl.append(mIcon);
      } else {
        const mDot = document.createElement('span');
        mDot.className = 'rtn-lane-model-dot';
        mDot.setAttribute('aria-hidden', 'true');
        modelEl.append(mDot);
      }
      const mName = document.createElement('span');
      mName.className = 'rtn-lane-model-name';
      mName.textContent = shortModel(modelId);
      modelEl.append(mName);

      const stateEl = document.createElement('div');
      stateEl.className = 'rtn-lane-state';
      const isWorking = lane.status === 'running' || lane.status === 'verifying';
      if (isWorking) {
        const label = document.createElement('span');
        label.className = 'rtn-lane-state-label pending-label';
        label.textContent = laneActivity(lane).label;
        stateEl.append(laneMark(lane), label);
        if (lane.changedFiles?.length) {
          const filesEl = document.createElement('span');
          filesEl.className = 'rtn-lane-state-meta';
          filesEl.textContent = `· ${lane.changedFiles.length} file${lane.changedFiles.length === 1 ? '' : 's'}`;
          stateEl.append(filesEl);
        }
      } else {
        const stateParts = [STATUS_LABELS[lane.status] || lane.status];
        if (lane.changedFiles?.length) stateParts.push(`${lane.changedFiles.length} file${lane.changedFiles.length === 1 ? '' : 's'}`);
        stateEl.textContent = stateParts.join(' · ');
      }

      trigger.append(titleRow, modelEl, stateEl);
      bindActions(trigger, run.runId, lane.id);
      col.append(spine, node, trigger);

      // Per-lane live preview thumbnail / status tile (ORCH-01 Slice 1: CAD, PCB, Web, Video, Test)
      if (lane.preview) {
        const pv = lane.preview;
        const kind = String(pv.kind || 'web').toLowerCase();
        const badgeLabel = PREVIEW_KIND_LABELS[kind] || kind.toUpperCase();
        const pvBtn = document.createElement('button');
        pvBtn.type = 'button';
        pvBtn.className = `rtn-lane-preview is-${kind}${pv.imageUri ? ' has-thumb' : ' is-strip'}${pv.status === 'fail' ? ' is-fail' : pv.status === 'pass' || pv.status === 'live' ? ' is-pass' : ''}`;
        pvBtn.title = `Open ${badgeLabel} preview: ${pv.label || pv.detail || pv.url || ''}`;
        pvBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          hideHoverCard(true);
          postAction('openLanePreview', { runId: run.runId, laneId: lane.id });
        });
        if (pv.imageUri) {
          const img = document.createElement('img');
          img.className = 'rtn-lane-preview-img';
          img.src = pv.imageUri;
          img.alt = `${lane.title || lane.id} ${badgeLabel} preview`;
          img.loading = 'lazy';
          const overlay = document.createElement('span');
          overlay.className = 'rtn-lane-preview-overlay';
          const tag = document.createElement('span');
          tag.className = `rtn-lane-preview-tag is-${kind}`;
          tag.textContent = badgeLabel;
          const cap = document.createElement('span');
          cap.className = 'rtn-lane-preview-cap';
          cap.textContent = pv.label || pv.detail || '';
          overlay.append(tag, cap);
          pvBtn.append(img, overlay);
        } else {
          const tag = document.createElement('span');
          tag.className = `rtn-lane-preview-tag is-${kind}`;
          tag.textContent = badgeLabel;
          const dot = document.createElement('span');
          dot.className = `rtn-lane-preview-dot is-${pv.status === 'fail' ? 'err' : pv.status === 'pass' || pv.status === 'live' ? 'ok' : 'run'}`;
          dot.setAttribute('aria-hidden', 'true');
          const cap = document.createElement('span');
          cap.className = 'rtn-lane-preview-cap';
          cap.textContent = pv.detail || pv.label || pv.url || 'Ready';
          pvBtn.append(tag, dot, cap);
        }
        col.appendChild(pvBtn);
      }

      // Cross-lane steer / handoff activity badge
      if (lane.handoffs?.length || lane.steers?.length) {
        const lastH = lane.handoffs?.[lane.handoffs.length - 1];
        const lastS = lane.steers?.[lane.steers.length - 1];
        const badge = document.createElement('div');
        badge.className = 'rtn-lane-orch-badge';
        if (lastH && (!lastS || Date.parse(lastH.at || '') >= Date.parse(lastS.at || ''))) {
          const fromTitle = run.lanes?.[lastH.fromLaneId]?.title || lastH.fromLaneId;
          badge.textContent = `↳ from ${fromTitle}`;
          badge.title = lastH.note || badge.textContent;
        } else if (lastS) {
          badge.textContent = `Steered${lane.steers.length > 1 ? ` ×${lane.steers.length}` : ''}`;
          badge.title = `${lastS.by}: ${lastS.note}`;
        }
        col.appendChild(badge);
      }

      // Detail-level 4 & 5 inline metadata
      if (lane.worktree?.branch || laneDef.allow?.length) {
        const detail = document.createElement('div');
        detail.className = 'rtn-lane-detail';
        if (lane.worktree?.branch) {
          const br = document.createElement('span');
          br.className = 'rtn-lane-branch';
          br.textContent = lane.worktree.branch.replace(/^clanker\//, '');
          detail.appendChild(br);
        }
        if (laneDef.allow?.length) {
          const al = document.createElement('span');
          al.className = 'rtn-lane-allow';
          al.textContent = laneDef.allow.join(', ');
          detail.appendChild(al);
        }
        col.appendChild(detail);
      }

      if (lane.violations?.length || lane.error) {
        const err = document.createElement('div');
        err.className = 'rtn-lane-err';
        err.textContent = lane.violations?.length ? lane.violations.join('; ') : lane.error;
        col.appendChild(err);
      }

      col.addEventListener('mouseenter', () => showLaneHoverCard(col, run, step, laneDef, lane));
      col.addEventListener('mouseleave', () => hideHoverCard(false));
      trigger.addEventListener('focus', () => showLaneHoverCard(col, run, step, laneDef, lane));
      trigger.addEventListener('blur', () => hideHoverCard(false));

      return col;
    }

    /** Renders the overflow bundle column when scaling beyond maxInlineCols (e.g. 20+ agents). */
    function buildOverflowBundleColumn(run, step, overflowDefs, card) {
      const states = overflowDefs.map((d) => run.lanes?.[d.id]?.status || 'pending');
      const running = states.filter((s) => s === 'running' || s === 'verifying').length;
      const done = states.filter((s) => s === 'done' || s === 'merged').length;
      const failed = states.filter((s) => s === 'failed' || s === 'conflict').length;
      const tone = failed ? 'err' : running ? 'run' : done === overflowDefs.length ? 'ok' : 'muted';
      const drawerKey = `${run.runId}:${step.id}`;
      const isOpen = expandedOverflows.has(drawerKey);

      const col = document.createElement('div');
      col.className = `rtn-lane-col is-bundle is-${tone}`;
      col.dataset.bundle = '1';
      col.dataset.laneIds = overflowDefs.map((d) => d.id).join(',');
      col.dataset.tone = tone;

      const spine = document.createElement('span');
      spine.className = `rtn-lane-spine is-${tone}`;
      spine.setAttribute('aria-hidden', 'true');
      const node = document.createElement('span');
      node.className = 'rtn-lane-node';
      node.setAttribute('aria-hidden', 'true');

      const trigger = document.createElement('button');
      trigger.type = 'button';
      trigger.className = 'rtn-lane-trigger';
      trigger.setAttribute('aria-expanded', String(isOpen));
      trigger.addEventListener('click', () => {
        if (expandedOverflows.has(drawerKey)) expandedOverflows.delete(drawerKey);
        else expandedOverflows.add(drawerKey);
        renderCardContents(card, run);
      });

      const titleRow = document.createElement('div');
      titleRow.className = 'rtn-lane-title-row';
      const icon = document.createElement('span');
      icon.className = 'rtn-lane-wt-icon';
      icon.innerHTML = WORKTREE_SVG;
      const titleEl = document.createElement('span');
      titleEl.className = 'rtn-lane-title';
      titleEl.textContent = `+${overflowDefs.length} worktrees`;
      titleRow.append(icon, titleEl);

      const summary = document.createElement('div');
      summary.className = 'rtn-lane-state';
      const bits = [];
      if (running) bits.push(`${running} running`);
      if (done) bits.push(`${done} done`);
      if (failed) bits.push(`${failed} failed`);
      if (!bits.length) bits.push(`${overflowDefs.length} pending`);
      summary.textContent = bits.join(' · ');

      trigger.append(titleRow, summary);

      window.bindAgentContext(trigger, 'Worktree list actions', () => [
        { action: 'openAgents', text: 'Open agents', run: () => onOpenAgents?.(run.runId, overflowDefs[0]?.id || null) },
      ]);
      col.append(spine, node, trigger);
      return col;
    }

    function buildOverflowDrawer(run, overflowDefs) {
      const drawer = document.createElement('div');
      drawer.className = 'rtn-overflow-drawer';
      for (const laneDef of overflowDefs) {
        const lane = run.lanes?.[laneDef.id] || { id: laneDef.id, title: laneDef.title, status: 'pending' };
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'rtn-overflow-row';
        row.addEventListener('click', () => postAction('focusLane', { runId: run.runId, laneId: lane.id }));
        const dot = laneMark(lane);
        const name = document.createElement('span');
        name.className = 'rtn-overflow-name';
        name.textContent = lane.title || lane.id;
        const meta = document.createElement('span');
        meta.className = 'rtn-overflow-meta';
        meta.textContent = `${shortModel(lane.model || laneDef.model)} · ${STATUS_LABELS[lane.status] || lane.status}`;
        row.append(dot, name, meta);
        drawer.appendChild(row);
      }
      return drawer;
    }

    function addWorktreeStageLabel(stage: HTMLElement, count: number, continuing = false) {
      const label = document.createElement('div');
      label.className = 'rtn-stage-label';
      label.textContent = `${continuing ? 'Continuing worktrees' : 'Parallel worktrees'} · ${count}`;
      stage.appendChild(label);
    }

    function createManifold(kind: string, meta: Record<string, any> = {}) {
      const wrap = document.createElement('div') as HTMLDivElement & { _manifoldMeta?: Record<string, any> };
      wrap.className = `rtn-manifold is-${kind}`;
      wrap.setAttribute('aria-hidden', 'true');
      wrap.dataset.manifoldKind = kind;
      wrap._manifoldMeta = meta;
      const svg = svgEl('svg', { height: MANIFOLD_H });
      wrap.appendChild(svg);
      return wrap;
    }

    /** Measures actual .rtn-lane-spine X coordinates and paints pixel-accurate SVG fork/merge curves. */
    function syncCardManifolds(card: Element) {
      const manifolds = card.querySelectorAll<HTMLDivElement & { _manifoldMeta?: Record<string, any> }>('.rtn-manifold');
      for (const wrap of manifolds) {
        const svg = wrap.querySelector('svg');
        const meta = wrap._manifoldMeta;
        if (!svg || !meta) continue;
        const stage = meta.stageEl;
        if (!stage?.isConnected) continue;

        const wrapRect = wrap.getBoundingClientRect();
        const width = Math.max(120, wrapRect.width || card.clientWidth || 500);
        svg.setAttribute('viewBox', `0 0 ${width.toFixed(1)} ${MANIFOLD_H}`);
        svg.replaceChildren();

        const cols = [...stage.querySelectorAll(':scope > .rtn-lane-col')];
        if (!cols.length) continue;

        const targets = cols.map((col, idx) => {
          const spine = col.querySelector(':scope > .rtn-lane-spine');
          let cx;
          if (wrapRect.width > 0 && spine) {
            const sr = spine.getBoundingClientRect();
            cx = sr.left - wrapRect.left + sr.width / 2;
          } else {
            const colW = (width - 16) / cols.length;
            cx = 16 + idx * colW + 6.75;
          }
          const laneId = col.dataset.laneId || null;
          const laneIds = col.dataset.laneIds ? col.dataset.laneIds.split(',') : (laneId ? [laneId] : []);
          const tone = col.dataset.tone || 'muted';
          const agent = col.dataset.agent || '';
          const isBundle = col.dataset.bundle === '1';
          return { cx, laneIds, tone, agent, isBundle };
        });

        const drawPath = (d, tone, agent, extraClass = '') => {
          const p = svgEl('path', {
            d,
            class: `rtn-manifold-path is-${tone}${extraClass ? ` ${extraClass}` : ''}`,
          });
          if (agent === 'claude') p.style.setProperty('--lane-color', 'var(--claude-color)');
          else if (agent === 'codex') p.style.setProperty('--lane-color', 'var(--codex-color)');
          else if (agent === 'gemini') p.style.setProperty('--lane-color', 'var(--gemini-color)');
          else if (agent === 'auto') p.style.setProperty('--lane-color', 'var(--auto-color)');
          svg.appendChild(p);
        };

        if (meta.kind === 'fork') {
          const busY = 12;
          const maxCx = Math.max(...targets.map((t) => t.cx));
          // Single clean neutral manifold trunk from main spine across to the rightmost lane elbow
          if (maxCx > MAIN_SPINE_X + 2) {
            const r0 = Math.min(7, (maxCx - MAIN_SPINE_X) / 2, busY - 1);
            const trunkEnd = Math.max(MAIN_SPINE_X + r0, maxCx - r0);
            drawPath(`M ${MAIN_SPINE_X.toFixed(2)} 0 L ${MAIN_SPINE_X.toFixed(2)} ${(busY - r0).toFixed(2)} Q ${MAIN_SPINE_X.toFixed(2)} ${busY.toFixed(2)} ${(MAIN_SPINE_X + r0).toFixed(2)} ${busY.toFixed(2)} L ${trunkEnd.toFixed(2)} ${busY.toFixed(2)}`, 'muted', '');
          }
          // Each lane drops cleanly from the bus in its own provider color without overwriting siblings
          const firstDraw = !wrap.dataset.forkDrawn;
          wrap.dataset.forkDrawn = '1';
          for (let idx = 0; idx < targets.length; idx++) {
            const t = targets[idx];
            const dx = t.cx - MAIN_SPINE_X;
            const r = Math.min(7, Math.abs(dx) / 2, busY - 1, MANIFOLD_H - busY - 1);
            const d = Math.abs(dx) < 1.5
              ? `M ${t.cx.toFixed(2)} 0 L ${t.cx.toFixed(2)} ${MANIFOLD_H}`
              : `M ${(t.cx - r).toFixed(2)} ${busY.toFixed(2)} Q ${t.cx.toFixed(2)} ${busY.toFixed(2)} ${t.cx.toFixed(2)} ${(busY + r).toFixed(2)} L ${t.cx.toFixed(2)} ${MANIFOLD_H}`;
            drawPath(d, t.tone, t.agent, firstDraw ? 'is-fork-draw' : '');
            if (t.tone === 'run') {
              const fullD = Math.abs(dx) < 1.5
                ? `M ${t.cx.toFixed(2)} 0 L ${t.cx.toFixed(2)} ${MANIFOLD_H}`
                : `M ${MAIN_SPINE_X.toFixed(2)} 0 L ${MAIN_SPINE_X.toFixed(2)} ${(busY - r).toFixed(2)} Q ${MAIN_SPINE_X.toFixed(2)} ${busY.toFixed(2)} ${(MAIN_SPINE_X + r).toFixed(2)} ${busY.toFixed(2)} L ${(t.cx - r).toFixed(2)} ${busY.toFixed(2)} Q ${t.cx.toFixed(2)} ${busY.toFixed(2)} ${t.cx.toFixed(2)} ${(busY + r).toFixed(2)} L ${t.cx.toFixed(2)} ${MANIFOLD_H}`;
              drawPath(fullD, t.tone, t.agent, 'rtn-manifold-pulse is-fork-pulse');
            }
            if (t.isBundle) {
              const bx1 = Math.min(width - 4, t.cx + 5);
              const bx2 = Math.min(width - 2, t.cx + 10);
              drawPath(`M ${(t.cx - r).toFixed(2)} ${busY.toFixed(2)} L ${(bx1 - r).toFixed(2)} ${busY.toFixed(2)} Q ${bx1.toFixed(2)} ${busY.toFixed(2)} ${bx1.toFixed(2)} ${(busY + r).toFixed(2)} L ${bx1.toFixed(2)} ${MANIFOLD_H}`, t.tone, t.agent, 'is-ghost');
              drawPath(`M ${(t.cx - r).toFixed(2)} ${busY.toFixed(2)} L ${(bx2 - r).toFixed(2)} ${busY.toFixed(2)} Q ${bx2.toFixed(2)} ${busY.toFixed(2)} ${bx2.toFixed(2)} ${(busY + r).toFixed(2)} L ${bx2.toFixed(2)} ${MANIFOLD_H}`, t.tone, t.agent, 'is-ghost-2');
            }
          }
        } else if (meta.kind === 'merge') {
          const busY = 14;
          const mergedSet = meta.mergedSet || null; // null => merge all
          const mergingTargets = targets.filter((t) => !mergedSet || t.laneIds.some((id) => mergedSet.has(id)));
          const maxMergeCx = mergingTargets.length ? Math.max(...mergingTargets.map((t) => t.cx)) : MAIN_SPINE_X;
          if (maxMergeCx > MAIN_SPINE_X + 2) {
            const r0 = Math.min(7, (maxMergeCx - MAIN_SPINE_X) / 2, MANIFOLD_H - busY - 1);
            const busStart = Math.max(MAIN_SPINE_X + r0, maxMergeCx - r0);
            drawPath(`M ${busStart.toFixed(2)} ${busY.toFixed(2)} L ${(MAIN_SPINE_X + r0).toFixed(2)} ${busY.toFixed(2)} Q ${MAIN_SPINE_X.toFixed(2)} ${busY.toFixed(2)} ${MAIN_SPINE_X.toFixed(2)} ${(busY + r0).toFixed(2)} L ${MAIN_SPINE_X.toFixed(2)} ${MANIFOLD_H}`, 'muted', '');
          }
          for (const t of targets) {
            const mergesHere = !mergedSet || t.laneIds.some((id) => mergedSet.has(id));
            if (mergesHere) {
              const dx = t.cx - MAIN_SPINE_X;
              const r = Math.min(7, Math.abs(dx) / 2, busY - 1, MANIFOLD_H - busY - 1);
              const d = Math.abs(dx) < 1.5
                ? `M ${t.cx.toFixed(2)} 0 L ${t.cx.toFixed(2)} ${MANIFOLD_H}`
                : `M ${t.cx.toFixed(2)} 0 L ${t.cx.toFixed(2)} ${(busY - r).toFixed(2)} Q ${t.cx.toFixed(2)} ${busY.toFixed(2)} ${(t.cx - r).toFixed(2)} ${busY.toFixed(2)}`;
              drawPath(d, t.tone, t.agent);
              if (t.tone === 'ok' || t.tone === 'run') {
                const convD = Math.abs(dx) < 1.5
                  ? `M ${t.cx.toFixed(2)} 0 L ${t.cx.toFixed(2)} ${MANIFOLD_H}`
                  : `M ${t.cx.toFixed(2)} 0 L ${t.cx.toFixed(2)} ${(busY - r).toFixed(2)} Q ${t.cx.toFixed(2)} ${busY.toFixed(2)} ${(t.cx - r).toFixed(2)} ${busY.toFixed(2)} L ${(MAIN_SPINE_X + r).toFixed(2)} ${busY.toFixed(2)} Q ${MAIN_SPINE_X.toFixed(2)} ${busY.toFixed(2)} ${MAIN_SPINE_X.toFixed(2)} ${(busY + r).toFixed(2)} L ${MAIN_SPINE_X.toFixed(2)} ${MANIFOLD_H}`;
                drawPath(convD, t.tone, t.agent, 'rtn-manifold-pulse is-merge-pulse');
              }
              if (t.isBundle) {
                const bx1 = Math.min(width - 4, t.cx + 5);
                drawPath(`M ${bx1.toFixed(2)} 0 L ${bx1.toFixed(2)} ${(busY - r).toFixed(2)} Q ${bx1.toFixed(2)} ${busY.toFixed(2)} ${(bx1 - r).toFixed(2)} ${busY.toFixed(2)} L ${(t.cx - r).toFixed(2)} ${busY.toFixed(2)}`, t.tone, t.agent, 'is-ghost');
              }
            } else {
              // Continuing lane in a partial merge: passes straight down unbroken!
              drawPath(`M ${t.cx.toFixed(2)} 0 L ${t.cx.toFixed(2)} ${MANIFOLD_H}`, t.tone, t.agent);
            }
          }
        }
      }
    }

    function routinePlainStatus(run) {
      if (run.status === 'awaiting_gate_trust' || run.status === 'waiting_conflict') return 'Needs you';
      if (run.status === 'waiting_quota' || run.status === 'paused') return 'Waiting';
      if (run.status === 'running') return 'Working';
      return STATUS_LABELS[run.status] || run.status;
    }

    function inspectorEntries(runId, laneId, anchor) {
      const current = runs.get(runId);
      if (!current) return [];
      const lane = laneId ? current.lanes?.[laneId] : null;
      const step = (current.routine?.steps || []).find((item) =>
        item.id === laneId || (item.kind === 'split' && item.lanes?.some((part) => part.id === laneId)));
      const siblings = (step?.lanes || []).filter((item) => item.id !== laneId).map((item) => current.lanes?.[item.id] || item);
      const sup = current.supervisor || {};
      const entries: { action: string; text: string; run: () => void; danger: boolean }[] = [];
      const add = (action, text, runAction, cls = '') => entries.push({ action, text, danger: cls === 'is-danger', run: () => runAction(anchor) });
      const runAction = (action) => () => postAction(action, { runId });
      const laneAction = (action, extra = {}) => () => postAction(action, { runId, laneId, ...extra });

      if (lane) {
        add('focusLane', 'Open chat', laneAction('focusLane'), 'is-accent');
        if (lane.worktree?.path) add('diffLane', 'Inspect diff', laneAction('diffLane'));
        if (step && (lane.status === 'failed' || lane.status === 'paused')) {
          add('retry', 'Retry lane', laneAction('retry', { stepId: step.id }));
        }
        if (!TERMINAL_STATUSES.has(current.status)) {
          add('steer', 'Steer lane', (button) => openSteerPopover(button, current, lane), 'rtn-orch-trigger');
          if (siblings.length) add('pass', 'Pass context', (button) => openHandoffPopover(button, current, lane, siblings), 'rtn-orch-trigger');
        }
      }
      if (current.stagingBranch) add('openStaging', 'Open staging', runAction('openStaging'));
      if (Object.keys(current.lanes || {}).length > 1 && !TERMINAL_STATUSES.has(current.status)) {
        const label = sup.enabled ? (sup.status === 'inspecting' ? 'Supervisor inspecting…' : sup.status === 'resolving_conflict' ? 'Supervisor resolving…' : 'Supervisor on') : 'Supervise';
        add('toggleSupervisor', label, runAction('toggleSupervisor'));
        if (sup.enabled && sup.status !== 'inspecting') add('supervisorTick', 'Check now', runAction('supervisorTick'));
      }
      if (current.status === 'running') add('pause', 'Pause routine', runAction('pause'));
      if (current.status === 'paused' || current.status === 'waiting_quota') add('resume', 'Resume routine', runAction('resume'), 'is-accent');
      if (!TERMINAL_STATUSES.has(current.status) && current.status !== 'awaiting_gate_trust') add('cancel', 'Cancel routine', runAction('cancel'), 'is-danger');
      return entries;
    }

    function bindActions(anchor: HTMLElement, runId: string, laneId: string | null) {
      window.bindAgentContext(anchor, 'Routine actions', () => inspectorEntries(runId, laneId, anchor));
    }

    function renderCardContents(card, run) {
      if (hoverTargetEl && card.contains(hoverTargetEl)) hideHoverCard(true);
      card.replaceChildren();
      card.dataset.status = run.status;
      const cardWidth = card.clientWidth || transcriptEl?.clientWidth || 640;
      const inlineCap = maxInlineColsForWidth(cardWidth);
      card.dataset.inlineCap = String(inlineCap);

      const steps = run.routine?.steps || [];
      const doneCount = steps.filter((s) => ['done', 'skipped'].includes(run.stepStates?.[s.id]?.status)).length;
      const runTone = statusTone(run.status);
      const totalLanes = Object.keys(run.lanes || {}).length;

      // 1. Flat header row directly on the 7.75px book-spine
      const head = document.createElement('div');
      head.className = `rtn-head is-${runTone}`;
      const headNode = document.createElement('span');
      headNode.className = `rtn-head-node is-${runTone}`;
      headNode.setAttribute('aria-hidden', 'true');

      const titleGroup = document.createElement('div');
      titleGroup.className = 'rtn-head-main';
      const title = document.createElement('button');
      title.type = 'button';
      title.className = 'rtn-title';
      title.setAttribute('aria-label', 'Inspect ' + (run.title || 'routine'));
      title.addEventListener('click', () => onOpenAgents?.(run.runId, null));
      bindActions(title, run.runId, null);
      title.textContent = run.title || run.routineId;
      const statusText = document.createElement('span');
      statusText.className = `rtn-status is-${runTone}`;
      statusText.textContent = `${STATUS_LABELS[run.status] || run.status} · ${doneCount}/${steps.length}`;
      const plain = document.createElement('span');
      plain.className = `rtn-plain-status is-${runTone}`;
      const needsYou = run.status === 'awaiting_gate_trust' || run.status === 'waiting_conflict';
      plain.textContent = needsYou ? 'Needs you' : [routinePlainStatus(run), totalLanes ? `${totalLanes} ${totalLanes === 1 ? 'agent' : 'agents'}` : ''].filter(Boolean).join(' · ');
      if (needsYou) plain.classList.add('is-intervention');
      titleGroup.append(title, statusText, plain);

      if (run.stagingBranch) {
        const stgBtn = document.createElement('span');
        stgBtn.className = 'rtn-branch-chip';
        stgBtn.innerHTML = `${WORKTREE_SVG}<span></span>`;
        stgBtn.querySelector('span').textContent = run.stagingBranch.replace(/^clanker\//, '');
        stgBtn.title = `Staging worktree: ${run.stagingBranch}${run.stagingWorktree?.path ? `\n${run.stagingWorktree.path}` : ''}`;
        titleGroup.appendChild(stgBtn);
      }

      head.append(headNode, titleGroup);
      card.appendChild(head);

      // Quiet supervisor status line directly on the spine when watching
      if (run.supervisor?.lastNote && (run.supervisor.enabled || run.supervisor.tickCount > 0)) {
        const supNote = document.createElement('div');
        supNote.className = 'rtn-sup-note';
        const supModel = shortModel(run.supervisor.model || 'gemini:gemini-4-neon-high');
        supNote.innerHTML = `<span class="rtn-sup-dot${run.supervisor.enabled ? ' is-live' : ''}" aria-hidden="true"></span><span class="rtn-sup-note-who"></span><span class="rtn-sup-note-text"></span>`;
        supNote.querySelector('.rtn-sup-note-who').textContent = `${supModel}:`;
        supNote.querySelector('.rtn-sup-note-text').textContent = run.supervisor.lastNote;
        card.appendChild(supNote);
      }

      // 2. Inline spine notices (Gate approval / Conflict / Quota hold)
      if (run.status === 'awaiting_gate_trust') card.appendChild(buildGateTrustNotice(run));
      if (run.status === 'waiting_conflict' && run.conflict) card.appendChild(buildConflictNotice(run));
      if (run.status === 'waiting_quota' && run.quotaHold) {
        const qBox = document.createElement('div');
        qBox.className = 'rtn-spine-notice is-warn';
        qBox.textContent = `Paused on ${run.quotaHold.agent} quota: ${run.quotaHold.reason}${run.quotaHold.resetsAt ? ` (resets ${run.quotaHold.resetsAt})` : ''}`;
        card.appendChild(qBox);
      }

      // 3. Book-spline flow: tracks open parallel worktree stages, partial merges, and main-spine steps
      const flow = document.createElement('div');
      flow.className = 'rtn-flow';

      let openStage = null; // { stageEl, laneIds: Set<string>, defs: Map<id, laneDef> }

      for (let i = 0; i < steps.length; i++) {
        const step = steps[i];
        const ss = run.stepStates?.[step.id] || { id: step.id, kind: step.kind, status: 'pending' };
        const stepTone = statusTone(ss.status);

        if (step.kind === 'split') {
          const laneDefs = step.lanes || [];
          const { inline, overflow } = partitionLanesForScale(laneDefs, run, inlineCap);
          const colCount = inline.length + (overflow.length ? 1 : 0);

          const stageEl = document.createElement('div');
          stageEl.className = 'rtn-parallel-stage';
          stageEl.dataset.stepId = step.id;
          stageEl.classList.toggle('is-unbranched', laneDefs.length < 2);
          stageEl.style.setProperty('--rtn-cols', String(Math.max(1, colCount)));
          addWorktreeStageLabel(stageEl, laneDefs.length);

          for (const laneDef of inline) stageEl.appendChild(buildLaneColumn(run, step, laneDef));
          if (overflow.length) stageEl.appendChild(buildOverflowBundleColumn(run, step, overflow, card));

          if (laneDefs.length > 1) flow.appendChild(createManifold('fork', { kind: 'fork', stageEl }));
          flow.appendChild(stageEl);

          if (overflow.length && expandedOverflows.has(`${run.runId}:${step.id}`)) {
            flow.appendChild(buildOverflowDrawer(run, overflow));
          }

          openStage = {
            stageEl,
            step,
            laneIds: new Set(laneDefs.map((l) => l.id)),
            defs: new Map(laneDefs.map((l) => [l.id, l])),
          };

          // If no merge step follows this split, close the fork visually at the end of the flow
          const hasFollowingMerge = steps.slice(i + 1).some((s) => s.kind === 'merge');
          if (!hasFollowingMerge) {
            if (laneDefs.length > 1) flow.appendChild(createManifold('merge', { kind: 'merge', stageEl, mergedSet: null }));
            openStage = null;
          }
          continue;
        }

        if (step.kind === 'merge') {
          const fromIds = step.from || [];
          const mergedSet = fromIds.length ? new Set(fromIds) : null;
          const continuingDefs = [];
          if (openStage) {
            if (!openStage.stageEl.classList.contains('is-unbranched')) flow.appendChild(createManifold('merge', { kind: 'merge', stageEl: openStage.stageEl, mergedSet }));
            if (mergedSet) {
              for (const [id, def] of openStage.defs.entries()) {
                if (!mergedSet.has(id)) continuingDefs.push(def);
              }
            }
            openStage = null;
          }

          // Clean flat merge milestone row on the reunited 7.75px spine
          const mergeRow = document.createElement('div');
          mergeRow.className = `rtn-spine-step is-${stepTone}`;
          mergeRow.dataset.stepId = step.id;
          mergeRow.dataset.kind = 'merge';

          const mNode = document.createElement('span');
          mNode.className = 'rtn-step-node';
          mNode.setAttribute('aria-hidden', 'true');

          const mHead = document.createElement('div');
          mHead.className = 'rtn-step-head';
          const mIcon = document.createElement('span');
          mIcon.className = 'rtn-step-icon';
          mIcon.innerHTML = MERGE_SVG;
          const mTitle = document.createElement('span');
          mTitle.className = 'rtn-step-title';
          mTitle.textContent = step.title || 'Merge worktrees';
          const mMeta = document.createElement('span');
          mMeta.className = 'rtn-step-meta';
          const mergedCount = (ss.mergedLanes || []).length;
          const totalFrom = fromIds.length;
          mMeta.textContent = `${mergedCount}/${totalFrom} merged${continuingDefs.length ? ` · ${continuingDefs.length} continuing` : ''}`;
          mHead.append(mIcon, mTitle, mMeta);
          mergeRow.append(mNode, mHead);
          if (ss.error) {
            const err = document.createElement('div');
            err.className = 'rtn-lane-err';
            err.textContent = ss.error;
            mergeRow.appendChild(err);
          }
          flow.appendChild(mergeRow);

          // Partial merge: render continuing unmerged lanes right below so their splines stay live!
          if (continuingDefs.length) {
            const contStage = document.createElement('div');
            contStage.className = 'rtn-parallel-stage has-left-stem';
            contStage.style.setProperty('--rtn-cols', String(Math.min(inlineCap, continuingDefs.length)));
            addWorktreeStageLabel(contStage, continuingDefs.length, true);
            for (const def of continuingDefs.slice(0, inlineCap)) {
              contStage.appendChild(buildLaneColumn(run, step, def));
            }
            flow.appendChild(contStage);
            const hasLaterMerge = steps.slice(i + 1).some((s) => s.kind === 'merge');
            if (hasLaterMerge) {
              openStage = {
                stageEl: contStage,
                step,
                laneIds: new Set(continuingDefs.map((d) => d.id)),
                defs: new Map(continuingDefs.map((d) => [d.id, d])),
              };
            } else {
              flow.appendChild(createManifold('merge', { kind: 'merge', stageEl: contStage, mergedSet: null }));
            }
          }
          continue;
        }

        if (step.kind === 'turn') {
          const turnRow = document.createElement('div');
          turnRow.className = `rtn-spine-step is-${stepTone}`;
          turnRow.dataset.stepId = step.id;
          turnRow.dataset.kind = 'turn';
          const lane = run.lanes?.[step.id] || { id: step.id, title: step.title, status: ss.status };
          const tNode = document.createElement('span');
          tNode.className = 'rtn-step-node';
          tNode.setAttribute('aria-hidden', 'true');
          const tHead = document.createElement('div');
          tHead.className = 'rtn-step-head';
          const tTitle = document.createElement('span');
          tTitle.className = 'rtn-step-title';
          tTitle.textContent = step.title || step.id;
          const tMeta = document.createElement('span');
          tMeta.className = 'rtn-step-meta';
          const tModel = document.createElement('span');
          tModel.className = 'rtn-step-model';
          const model = shortModel(lane.model || step.model);
          tModel.textContent = model ? model + ' · ' : '';
          tMeta.append(tModel, document.createTextNode(STATUS_LABELS[lane.status] || lane.status));
          tHead.append(tTitle, tMeta);
          turnRow.append(tNode, tHead);
          flow.appendChild(turnRow);
          continue;
        }

        if (step.kind === 'gate') {
          const gateRow = document.createElement('div');
          gateRow.className = `rtn-spine-step is-${stepTone}`;
          gateRow.dataset.stepId = step.id;
          gateRow.dataset.kind = 'gate';

          const gNode = document.createElement('span');
          gNode.className = 'rtn-step-node';
          gNode.setAttribute('aria-hidden', 'true');

          const gHead = document.createElement('div');
          gHead.className = 'rtn-step-head';
          const gIcon = document.createElement('span');
          gIcon.className = 'rtn-step-icon';
          gIcon.innerHTML = GATE_SVG;
          const gTitle = document.createElement('span');
          gTitle.className = 'rtn-step-title';
          gTitle.textContent = step.title || 'Verify';
          const gMeta = document.createElement('span');
          gMeta.className = 'rtn-step-meta';
          const passed = (ss.gateResults || []).filter((r) => r.ok).length;
          gMeta.textContent = ss.gateResults?.length
            ? `${passed}/${(step.commands || []).length} passed`
            : `${(step.commands || []).length} check${(step.commands || []).length === 1 ? '' : 's'}`;
          gHead.append(gIcon, gTitle, gMeta);
          gateRow.append(gNode, gHead);

          if (ss.gateResults?.length) {
            const gList = document.createElement('div');
            gList.className = 'rtn-gate-list';
            ss.gateResults.forEach((res, idx) => {
              const gItem = document.createElement('div');
              gItem.className = `rtn-gate-row is-${res.ok ? 'ok' : 'err'}`;
              const gTop = document.createElement('div');
              gTop.className = 'rtn-gate-top';
              const gMark = document.createElement('span');
              gMark.className = 'rtn-gate-mark';
              gMark.textContent = res.ok ? '✓' : '✕';
              const gCmd = document.createElement('code');
              gCmd.className = 'rtn-gate-cmd';
              const formatted = formatGateCommand(res.command);
              gCmd.textContent = formatted.cmd;
              gCmd.title = formatted.raw;
              const gDur = document.createElement('span');
              gDur.className = 'rtn-gate-dur';
              gDur.textContent = `${res.ok ? '' : `exit ${res.exitCode ?? '?'} · `}${formatDuration(res.durationMs)}`;
              gTop.append(gMark, gCmd, gDur);

              if (res.tail) {
                const logKey = `${run.runId}:${step.id}:${idx}`;
                const expanded = expandedLogs.has(logKey) || !res.ok;
                const toggle = document.createElement('button');
                toggle.type = 'button';
                toggle.className = 'rtn-mini';
                toggle.textContent = expanded ? 'Hide' : 'Log';
                toggle.addEventListener('click', () => {
                  if (expandedLogs.has(logKey)) expandedLogs.delete(logKey);
                  else expandedLogs.add(logKey);
                  renderCardContents(card, run);
                });
                gTop.appendChild(toggle);
                gItem.appendChild(gTop);
                if (expanded) {
                  const pre = document.createElement('pre');
                  pre.className = 'rtn-gate-log';
                  pre.textContent = res.tail;
                  gItem.appendChild(pre);
                }
              } else {
                gItem.appendChild(gTop);
              }
              gList.appendChild(gItem);
            });
            gateRow.appendChild(gList);

            if (ss.status === 'paused' || ss.status === 'failed') {
              const gActs = document.createElement('div');
              gActs.className = 'rtn-lane-actions';
              gActs.style.display = 'flex';
              const retry = document.createElement('button');
              retry.type = 'button';
              retry.className = 'rtn-mini is-accent';
              retry.textContent = 'Retry';
              retry.addEventListener('click', () => postAction('retry', { runId: run.runId, stepId: step.id }));
              const skip = document.createElement('button');
              skip.type = 'button';
              skip.className = 'rtn-mini';
              skip.textContent = 'Skip';
              skip.addEventListener('click', () => postAction('skip', { runId: run.runId }));
              gActs.append(retry, skip);
              gateRow.appendChild(gActs);
            }
          } else if (ss.error) {
            const err = document.createElement('div');
            err.className = 'rtn-lane-err';
            err.textContent = ss.error;
            gateRow.appendChild(err);
          }

          flow.appendChild(gateRow);
        }
      }

      // If any continuing lanes remained open at the end of the routine, close them gracefully
      if (openStage) {
        if (!openStage.stageEl.classList.contains('is-unbranched')) flow.appendChild(createManifold('merge', { kind: 'merge', stageEl: openStage.stageEl, mergedSet: null }));
      }

      card.appendChild(flow);

      if (run.endReason && TERMINAL_STATUSES.has(run.status)) {
        const foot = document.createElement('div');
        foot.className = 'rtn-foot';
        foot.textContent = run.endReason;
        card.appendChild(foot);
      }

      if (resizeObserver && !observedCards.has(card)) {
        observedCards.add(card);
        resizeObserver.observe(card);
      }
      requestAnimationFrame(() => syncCardManifolds(card));
    }

    function ensureCard(runId, fallbackTitle = 'Routine') {
      let card = transcriptEl?.querySelector(`.routine-block[data-run-id="${CSS.escape(runId)}"]`);
      if (!card) {
        card = document.createElement('section');
        card.className = 'routine-block';
        card.dataset.runId = runId;
        card.setAttribute('aria-label', `Routine: ${fallbackTitle}`);
      }
      const run = runs.get(runId);
      if (run) {
        renderCardContents(card, run);
      } else {
        card.replaceChildren();
        const stub = document.createElement('div');
        stub.className = 'rtn-head';
        const node = document.createElement('span');
        node.className = 'rtn-head-node';
        const label = document.createElement('span');
        label.className = 'rtn-title';
        label.textContent = `${fallbackTitle} · loading…`;
        stub.append(node, label);
        card.appendChild(stub);
      }
      return card;
    }

    // Floating Liquid Glass Parallel Split authoring popover (lives on document.body, outside .compose-row).
    const splitPopover = document.createElement('div');
    splitPopover.id = 'splitComposerPopover';
    splitPopover.className = 'split-popover';
    splitPopover.setAttribute('role', 'dialog');
    splitPopover.setAttribute('aria-label', 'Parallel split routine');
    splitPopover.hidden = true;
    document.body.appendChild(splitPopover);

    let splitDraftLanes = [];
    let splitAnchorEl = null;

    function closeSplitPopover({ returnFocus = false } = {}) {
      if (splitPopover.hidden) return;
      splitPopover.hidden = true;
      const prev = splitAnchorEl;
      splitAnchorEl = null;
      if (returnFocus && prev?.isConnected) prev.focus({ preventScroll: true });
    }

    function positionSplitPopover() {
      const pad = 10;
      const w = Math.min(440, Math.max(280, window.innerWidth - pad * 2));
      splitPopover.style.width = `${w}px`;
      const rect = splitAnchorEl?.isConnected ? splitAnchorEl.getBoundingClientRect() : null;
      const left = rect
        ? Math.max(pad, Math.min(rect.right - w, window.innerWidth - w - pad))
        : Math.max(pad, Math.round((window.innerWidth - w) / 2));
      const h = splitPopover.offsetHeight || 300;
      const aboveTop = rect ? rect.top - h - 8 : Math.max(pad, window.innerHeight - h - 90);
      const top = Math.max(pad, Math.min(aboveTop, window.innerHeight - h - pad));
      splitPopover.style.left = `${Math.round(left)}px`;
      splitPopover.style.top = `${Math.round(top)}px`;
    }

    function renderSplitPopover() {
      splitPopover.replaceChildren();
      const head = document.createElement('div');
      head.className = 'split-pop-head';
      const titleWrap = document.createElement('div');
      titleWrap.className = 'split-pop-title';
      titleWrap.innerHTML = `${SPLIT_SVG}<span>Parallel Worktree Split</span>`;
      const headBtns = document.createElement('div');
      headBtns.className = 'split-pop-head-btns';
      const loadMdBtn = document.createElement('button');
      loadMdBtn.type = 'button';
      loadMdBtn.className = 'rtn-btn';
      loadMdBtn.textContent = 'Load .md…';
      loadMdBtn.title = 'Run a Markdown routine file from disk';
      loadMdBtn.addEventListener('click', () => {
        closeSplitPopover();
        vscode.postMessage({ type: 'routineCommand', args: 'run' });
      });
      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'rtn-btn';
      closeBtn.textContent = '×';
      closeBtn.setAttribute('aria-label', 'Close parallel split');
      closeBtn.addEventListener('click', () => closeSplitPopover({ returnFocus: true }));
      headBtns.append(loadMdBtn, closeBtn);
      head.append(titleWrap, headBtns);

      const list = document.createElement('div');
      list.className = 'split-pop-lanes';
      splitDraftLanes.forEach((lane, idx) => {
        const row = document.createElement('div');
        row.className = 'split-pop-lane';
        const lHead = document.createElement('div');
        lHead.className = 'split-pop-lane-head';
        const idTag = document.createElement('span');
        idTag.className = 'split-pop-lane-id';
        idTag.textContent = `W${idx + 1}`;
        const allowInput = document.createElement('input');
        allowInput.type = 'text';
        allowInput.className = 'split-pop-allow';
        allowInput.placeholder = 'allow globs (optional, e.g. src/a/**)';
        allowInput.value = lane.allow || '';
        allowInput.addEventListener('input', () => { lane.allow = allowInput.value; });
        lHead.append(idTag, allowInput);
        if (splitDraftLanes.length > 2) {
          const del = document.createElement('button');
          del.type = 'button';
          del.className = 'rtn-mini is-danger';
          del.textContent = '×';
          del.setAttribute('aria-label', `Remove lane ${idx + 1}`);
          del.addEventListener('click', () => {
            splitDraftLanes.splice(idx, 1);
            renderSplitPopover();
          });
          lHead.appendChild(del);
        }
        const ta = document.createElement('textarea');
        ta.className = 'split-pop-prompt';
        ta.rows = 2;
        ta.placeholder = `Lane ${idx + 1} prompt…`;
        ta.value = lane.prompt || '';
        ta.addEventListener('input', () => { lane.prompt = ta.value; });
        row.append(lHead, ta);
        list.appendChild(row);
      });

      const opts = document.createElement('div');
      opts.className = 'split-pop-opts';
      const mergeLabel = document.createElement('label');
      mergeLabel.className = 'rtn-check';
      mergeLabel.style.marginLeft = '0';
      const mergeCb = document.createElement('input');
      mergeCb.type = 'checkbox';
      mergeCb.checked = true;
      mergeLabel.append(mergeCb, document.createTextNode('Merge into staging branch'));
      const gateInput = document.createElement('input');
      gateInput.type = 'text';
      gateInput.className = 'split-pop-gate';
      gateInput.placeholder = 'Optional gate cmd (e.g. npm test)';
      opts.append(mergeLabel, gateInput);

      const submitSplit = (mode) => {
        const lanes = splitDraftLanes
          .map((l, i) => ({
            id: `w${i + 1}`,
            title: `Lane ${i + 1}`,
            prompt: String(l.prompt || '').trim(),
            allow: String(l.allow || '').split(',').map((s) => s.trim()).filter(Boolean),
          }))
          .filter((l) => l.prompt);
        if (!lanes.length) {
          splitPopover.querySelector('textarea')?.focus();
          return;
        }
        const gateCmd = gateInput.value.trim();
        postAction(mode === 'queue' ? 'queue' : 'start', {
          title: `Parallel Split (${lanes.length} lanes)`,
          lanes,
          merge: mergeCb.checked,
          gateCommands: gateCmd ? [gateCmd] : [],
        });
        closeSplitPopover();
      };

      const foot = document.createElement('div');
      foot.className = 'split-pop-foot';
      const addLaneBtn = document.createElement('button');
      addLaneBtn.type = 'button';
      addLaneBtn.className = 'rtn-btn';
      addLaneBtn.textContent = '+ Lane';
      addLaneBtn.disabled = splitDraftLanes.length >= 20;
      addLaneBtn.addEventListener('click', () => {
        splitDraftLanes.push({ prompt: '', allow: '' });
        renderSplitPopover();
      });

      const footActs = document.createElement('div');
      footActs.className = 'split-pop-foot-actions';
      const busy = Boolean(isChatBusy?.() || activeRunFor(currentChatId));
      const queueBtn = document.createElement('button');
      queueBtn.type = 'button';
      queueBtn.className = busy ? 'rtn-btn is-accent' : 'rtn-btn';
      queueBtn.textContent = 'Queue Parallel';
      queueBtn.addEventListener('click', () => submitSplit('queue'));

      const runBtn = document.createElement('button');
      runBtn.type = 'button';
      runBtn.className = busy ? 'rtn-btn' : 'rtn-btn is-accent';
      runBtn.textContent = 'Run Parallel';
      runBtn.addEventListener('click', () => submitSplit('start'));

      footActs.append(queueBtn, runBtn);
      foot.append(addLaneBtn, footActs);

      splitPopover.append(head, list, opts, foot);
      positionSplitPopover();
    }

    function openSplitPopover(anchorEl, seedPrompts = []) {
      if (!splitPopover.hidden && splitAnchorEl === anchorEl) {
        closeSplitPopover({ returnFocus: false });
        return;
      }
      splitAnchorEl = anchorEl || null;
      splitDraftLanes = seedPrompts.length >= 2
        ? seedPrompts.slice(0, 12).map((p) => ({ prompt: String(p || ''), allow: '' }))
        : [{ prompt: String(seedPrompts[0] || ''), allow: '' }, { prompt: '', allow: '' }];
      splitPopover.hidden = false;
      renderSplitPopover();
      splitPopover.querySelector('textarea')?.focus({ preventScroll: true });
    }

    document.addEventListener('pointerdown', (e) => {
      const target = e.target as Node | null;
      if (!hoverCard.hidden && !hoverCard.contains(target) && (!hoverTargetEl || !hoverTargetEl.contains(target))) {
        hideHoverCard(true);
      }
      if (splitPopover.hidden) return;
      if (splitPopover.contains(target) || (splitAnchorEl && splitAnchorEl.contains(target))) return;
      closeSplitPopover();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (!hoverCard.hidden) hideHoverCard(true);
        if (!splitPopover.hidden) {
          e.preventDefault();
          e.stopPropagation();
          closeSplitPopover({ returnFocus: true });
        }
      }
    });
    window.addEventListener('resize', () => {
      if (!splitPopover.hidden) positionSplitPopover();
      if (!hoverCard.hidden && hoverTargetEl) positionHoverCard(hoverTargetEl);
    });

    return {
      SPLIT_SVG,
      WORKTREE_SVG,
      setChatId(chatId) {
        currentChatId = chatId || null;
        closeSplitPopover();
        hideHoverCard(true);
        syncBreadcrumb();
        onActiveChange?.();
      },
      renderStoredPointer(message) {
        if (!message?.runId) return null;
        return ensureCard(message.runId, message.title || message.routineId || 'Routine');
      },
      onSnapshot(run, { appendIfMissing = true } = {}) {
        if (!run?.runId) return;
        runs.set(run.runId, run);
        syncBreadcrumb();
        if (run.parentChatId === currentChatId && transcriptEl) {
          let card = transcriptEl.querySelector(`.routine-block[data-run-id="${CSS.escape(run.runId)}"]`);
          if (!card && appendIfMissing) {
            card = ensureCard(run.runId, run.title);
            transcriptEl.appendChild(card);
          } else if (card) {
            renderCardContents(card, run);
          }
        }
        onRunSnapshot?.(run);
        onActiveChange?.();
      },
      getRun(runId) {
        return runs.get(runId) || null;
      },
      bindActions,
      getRunsForChat(chatId = currentChatId) {
        return [...runs.values()].filter((r) => r.parentChatId === chatId);
      },
      hasActiveRoutine(chatId = currentChatId) {
        return Boolean(activeRunFor(chatId));
      },
      openSplitPopover,
      closeSplitPopover,
    };
  };
})();
