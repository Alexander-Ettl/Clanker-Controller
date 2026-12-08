/* Shared UTF-16 offsets for the extension host and composer. */
(() => {
  const links = /\b[a-z][a-z0-9+.-]*:\/\/\S*|\bwww\.\S+|\S+@\S+\.\S+|\b(?:[\w-]+\.)+(?:com|org|net|io|dev|ai|app|co|de|me|gg|so|sh|xyz|edu|gov|info)\b\S*|(?:[A-Za-z]:)?[\\/][\w.\\/-]{3,}|\b[\w.-]+\/[\w.\/-]+/gi;
  const protectedText = /(```|~~~)[\s\S]*?(?:\1|(?![\s\S]))|`[^`\n]*(?:`|$)|(?:https?:\/\/|www\.|[A-Za-z]:[\\/]|\.{1,2}[\\/]|~[\\/])[^\s<>()]+|[^\s<>()]+[\\/][^\s<>()]+|(?:^|(?<=\s))[@/]\S+|\b[\w-]+(?:\.[\w-]+)+\b|\b(?:[\w]*_[\w]*|[a-z]+[A-Z][\w]*|\w*\d\w*)\b/gmu;
  const word = /\p{L}[\p{L}\p{M}]*(?:['’][\p{L}\p{M}]+)*/gu;
  const fold = value => String(value).normalize('NFC').toLowerCase();
  const seed = ['gepusht', 'gemergt', 'gefixt', 'deployen', 'rebasen', 'committet', 'debuggen', 'refactoren', 'Clanker', 'Codex', 'GitHub'];
  const stripLinks = text => String(text || '').replace(links, ' ');
  const blank = match => match.replace(/[^\r\n]/g, ' ');
  function mask(text) { return text.replace(protectedText, blank).replace(links, blank); }
  function words(text) {
    return [...text.matchAll(word)].map(match => ({ start: match.index, end: match.index + match[0].length, word: match[0] }));
  }
  function predictionTarget(text, cursor) {
    if (cursor !== text.length || !text.trim() || /^\s*\//.test(text)) return null;
    const prose = mask(text);
    const last = text.trimEnd().length - 1;
    if (prose[last] !== text[last]) return null;
    const prefix = /[\p{L}\p{M}][\p{L}\p{M}\d_]*$/u.exec(text)?.[0] || '';
    if (prefix && !prose.endsWith(prefix) && !/^[\p{L}][\w-]*$/u.test(prefix)) return null;
    if (!prefix && !/\s$/.test(text)) return null;
    return { start: cursor - prefix.length, prefix };
  }
  const api = { stripLinks, mask, words, fold, seed, predictionTarget };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else window.ClankerProse = api;
})();
