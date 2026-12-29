'use strict';

// Fast, deterministic live dictionary & phonetic post-correction pass for speech-to-text output
// (especially on-device NVIDIA Parakeet, which has no built-in vocabulary prompt).
//
// Runs in three conservative tiers so common English/German prose is never mangled:
//   1. Explicit learned aliases (`[misheard, term]` pairs from prior user corrections) — exact phrase match.
//   2. Exact spelling / compound normalization (`on shape` -> `Onshape`, `ai chat panel` -> `aiChatPanel`,
//      `hochschule muenchen` -> `Hochschule München`, `github` -> `GitHub`).
//   3. Conservative bilingual EN/DE phonetic matching for proper nouns & technical terms
//      (`technomatrix` -> `Tecnomatix`, `Tanker UI` -> `Clanker UI`, `Parakit` -> `Parakeet`,
//      `clankard` -> `clankerd`, `sherpa onyx` -> `sherpa-onnx`).

const { phoneticKey, splitPossessive } = require('./tech-dictionary.ts') as {
  phoneticKey: (value: string) => string;
  splitPossessive: (word: string) => { stem: string; suffix: string };
};

interface DictionaryTermInput {
  term: string;
  source?: string;
}

interface CorrectorOptions {
  /** Ranked enabled dictionary entries (or plain term strings) for the active project + shared pool. */
  terms?: ReadonlyArray<string | DictionaryTermInput>;
  /** Explicit `[misheard, correct]` learned alias pairs, strongest first. */
  aliases?: ReadonlyArray<readonly [string, string]>;
  /** Maximum number of dictionary terms to index (keeps per-utterance latency sub-millisecond). */
  maxTerms?: number;
}

interface CompiledAlias {
  misheard: string;
  term: string;
  re: RegExp;
}

interface CompiledTerm {
  term: string;
  source: string;
  rank: number;
  parts: string[];
  partLowers: string[];
  partPhons: string[];
  joinedLower: string;
  joinedAscii: string;
  joinedPhon: string;
  joinedCons: string;
  distinctiveCasing: boolean;
  isCommonTerm: boolean;
  allPartsCommon: boolean;
}

interface TokenInfo {
  raw: string;
  start: number;
  end: number;
  stem: string;
  suffix: string;
  rawLower: string;
  folded: string;
  phon: string;
  cons: string;
  isCommon: boolean;
}

interface LiveDictionaryCorrector {
  correct: (text: string) => string;
  termCount: number;
  aliasCount: number;
}

// High-frequency English & German prose words that must never be phonetically overwritten
// as standalone single tokens or force-capitalized from scanned README headings.
const COMMON_WORDS = new Set([
  // English function & everyday words
  'a', 'about', 'above', 'accept', 'account', 'accounts', 'action', 'actions', 'active', 'actually', 'add', 'added',
  'adding', 'after', 'again', 'against', 'agent', 'agents', 'ago', 'agree', 'all', 'allow', 'almost', 'alone', 'along',
  'already', 'also', 'always', 'am', 'among', 'an', 'and', 'another', 'answer', 'answered', 'answers', 'any', 'anyone',
  'anything', 'app', 'appear', 'apply', 'are', 'area', 'around', 'as', 'ask', 'asked', 'at', 'attach', 'audio', 'auto',
  'available', 'away', 'back', 'background', 'bad', 'bar', 'base', 'based', 'basic', 'be', 'because', 'become', 'been',
  'before', 'begin', 'behind', 'being', 'below', 'best', 'better', 'between', 'big', 'bit', 'black', 'block', 'blocks',
  'blue', 'board', 'body', 'book', 'both', 'bottom', 'box', 'branch', 'break', 'brief', 'bring', 'browser', 'bug',
  'bugs', 'build', 'building', 'built', 'bunch', 'but', 'button', 'buttons', 'buy', 'by', 'cache', 'call', 'called',
  'can', 'cancel', 'card', 'cards', 'care', 'case', 'catch', 'cause', 'center', 'certain', 'change', 'changed',
  'changes', 'chat', 'chats', 'check', 'checked', 'checking', 'chip', 'choose', 'clean', 'clear', 'click', 'client',
  'clip', 'close', 'closed', 'cloud', 'code', 'color', 'column', 'come', 'comes', 'coming', 'command', 'commands',
  'comment', 'commit', 'common', 'compare', 'complete', 'computer', 'config', 'confirm', 'connect', 'connected',
  'content', 'context', 'continue', 'control', 'controls', 'copy', 'core', 'correct', 'cost', 'could', 'count',
  'couple', 'course', 'cover', 'create', 'created', 'current', 'currently', 'custom', 'cut', 'dark', 'data', 'date',
  'day', 'days', 'dead', 'deal', 'debug', 'decide', 'default', 'defaults', 'delete', 'demo', 'depend', 'design',
  'desktop', 'detail', 'details', 'detect', 'device', 'did', 'diff', 'different', 'direct', 'directory', 'disable',
  'display', 'do', 'doc', 'docs', 'document', 'does', 'doing', 'done', 'dot', 'dots', 'double', 'down', 'download',
  'draft', 'drag', 'draw', 'drop', 'due', 'during', 'each', 'earlier', 'early', 'easy', 'edit', 'edited', 'editor',
  'edits', 'effect', 'either', 'element', 'else', 'email', 'empty', 'enable', 'enabled', 'end', 'engine', 'english',
  'enough', 'enter', 'entire', 'entry', 'error', 'errors', 'even', 'event', 'events', 'ever', 'every', 'everything',
  'exact', 'exactly', 'example', 'except', 'exist', 'exists', 'exit', 'expand', 'expect', 'explain', 'export', 'extra',
  'eye', 'face', 'fact', 'fail', 'failed', 'fails', 'fall', 'fallback', 'false', 'far', 'fast', 'faster', 'feature',
  'feed', 'feel', 'few', 'field', 'figure', 'file', 'files', 'fill', 'filter', 'final', 'find', 'fine', 'finish',
  'finished', 'fire', 'first', 'fit', 'five', 'fix', 'fixed', 'fixes', 'flag', 'flat', 'flow', 'focus', 'fold',
  'folder', 'folders', 'follow', 'font', 'for', 'force', 'form', 'format', 'found', 'four', 'frame', 'free', 'fresh',
  'from', 'front', 'full', 'function', 'further', 'future', 'game', 'gap', 'general', 'generate', 'german', 'get',
  'gets', 'getting', 'give', 'given', 'glass', 'global', 'go', 'goal', 'goes', 'going', 'gone', 'good', 'got', 'gray',
  'great', 'green', 'grey', 'grid', 'group', 'grow', 'guard', 'guess', 'guide', 'had', 'half', 'hand', 'handle',
  'happen', 'happens', 'hard', 'has', 'have', 'having', 'he', 'head', 'header', 'hear', 'heard', 'height', 'hello',
  'help', 'her', 'here', 'hey', 'hidden', 'hide', 'high', 'highlight', 'him', 'hint', 'his', 'history', 'hit', 'hold',
  'home', 'honestly', 'hook', 'hope', 'host', 'hot', 'hour', 'hours', 'house', 'how', 'however', 'hub', 'huge', 'human',
  'i', 'icon', 'icons', 'idea', 'idle', 'if', 'ignore', 'image', 'images', 'implement', 'import', 'important', 'improve',
  'in', 'include', 'index', 'info', 'inline', 'input', 'insert', 'inside', 'inspect', 'install', 'installed', 'instead',
  'into', 'is', 'issue', 'issues', 'it', 'item', 'items', 'its', 'itself', 'job', 'join', 'jump', 'just', 'keep',
  'keeps', 'kept', 'key', 'keyboard', 'keys', 'kill', 'kind', 'know', 'known', 'label', 'labels', 'land', 'lane',
  'language', 'languages', 'laptop', 'large', 'last', 'late', 'later', 'latest', 'launch', 'layer', 'layout', 'lead',
  'learn', 'learned', 'least', 'leave', 'left', 'length', 'less', 'let', 'lets', 'letter', 'level', 'levels', 'library',
  'license', 'life', 'light', 'like', 'likely', 'limit', 'limits', 'line', 'lines', 'link', 'links', 'liquid', 'list',
  'listen', 'little', 'live', 'load', 'loaded', 'loading', 'local', 'lock', 'log', 'login', 'logo', 'logs', 'long',
  'longer', 'look', 'looking', 'looks', 'loop', 'lose', 'lost', 'lot', 'low', 'lower', 'machine', 'made', 'mail',
  'main', 'make', 'makes', 'making', 'manage', 'manual', 'many', 'map', 'margin', 'mark', 'match', 'material', 'matter',
  'max', 'may', 'maybe', 'me', 'mean', 'means', 'measure', 'media', 'medium', 'meet', 'memory', 'mention', 'menu',
  'merge', 'message', 'messages', 'meta', 'meter', 'method', 'mic', 'middle', 'might', 'min', 'mind', 'mini', 'minimal',
  'minute', 'minutes', 'miss', 'missed', 'missing', 'mix', 'modal', 'mode', 'model', 'models', 'modern', 'modify',
  'moment', 'money', 'month', 'months', 'more', 'morning', 'most', 'mostly', 'motion', 'mount', 'mouse', 'move',
  'moving', 'much', 'multi', 'must', 'my', 'name', 'named', 'names', 'narrow', 'native', 'near', 'need', 'needed',
  'needs', 'neither', 'network', 'never', 'new', 'newer', 'newest', 'next', 'nice', 'night', 'nine', 'no', 'node',
  'noise', 'none', 'nor', 'normal', 'not', 'note', 'notes', 'nothing', 'notice', 'now', 'null', 'number', 'numbers',
  'object', 'obviously', 'of', 'off', 'offer', 'offline', 'often', 'ok', 'okay', 'old', 'older', 'on', 'once', 'one',
  'ones', 'online', 'only', 'open', 'opened', 'opening', 'option', 'options', 'or', 'orange', 'order', 'original',
  'other', 'others', 'otherwise', 'our', 'out', 'outline', 'output', 'outside', 'over', 'overlay', 'override', 'own',
  'owner', 'pack', 'package', 'pad', 'padding', 'page', 'pages', 'pair', 'pairs', 'palette', 'pane', 'panel', 'paper',
  'part', 'parts', 'pass', 'passed', 'past', 'paste', 'patch', 'path', 'paths', 'pattern', 'pause', 'paused', 'pay',
  'pending', 'people', 'per', 'percent', 'perfect', 'perhaps', 'period', 'permission', 'personal', 'phase', 'phone',
  'photo', 'phrase', 'pick', 'picked', 'picture', 'piece', 'pill', 'pills', 'pin', 'ping', 'pinned', 'pipe', 'place',
  'plain', 'plan', 'plane', 'plant', 'platform', 'play', 'please', 'plot', 'plugin', 'plus', 'point', 'pointer',
  'points', 'policy', 'polish', 'poll', 'pool', 'pop', 'port', 'position', 'possible', 'post', 'power', 'prefer',
  'prefix', 'prep', 'present', 'preset', 'press', 'pretty', 'prev', 'prevent', 'preview', 'previous', 'price',
  'primary', 'print', 'prior', 'private', 'probably', 'problem', 'problems', 'process', 'product', 'profile', 'program',
  'progress', 'project', 'projects', 'prompt', 'prompts', 'proper', 'properly', 'property', 'protect', 'protocol',
  'prototype', 'provide', 'provider', 'providers', 'proxy', 'public', 'publish', 'pull', 'pulse', 'pure', 'purple',
  'push', 'put', 'quality', 'query', 'question', 'questions', 'queue', 'queued', 'quick', 'quickly', 'quiet', 'quite',
  'quota', 'quote', 'radio', 'rail', 'ram', 'random', 'range', 'rank', 'rate', 'rather', 'raw', 'reach', 'react',
  'read', 'readable', 'reader', 'reading', 'ready', 'real', 'really', 'reason', 'rebuild', 'receive', 'recent',
  'recommend', 'recommended', 'record', 'recorded', 'recording', 'recover', 'red', 'redirect', 'redo', 'reduce',
  'reduced', 'ref', 'refresh', 'register', 'regular', 'reject', 'related', 'release', 'reload', 'remain', 'remember',
  'remote', 'remove', 'removed', 'rename', 'render', 'rendered', 'rendering', 'repeat', 'replace', 'reply', 'repo',
  'report', 'request', 'require', 'required', 'research', 'reset', 'resize', 'resolve', 'resolved', 'resource',
  'respect', 'respond', 'response', 'responsive', 'rest', 'restart', 'restore', 'result', 'results', 'resume', 'retry',
  'return', 'returns', 'review', 'rewrite', 'rich', 'rid', 'right', 'ring', 'rings', 'risk', 'role', 'roll', 'room',
  'root', 'rotate', 'rough', 'round', 'rounded', 'route', 'router', 'routine', 'row', 'rows', 'rule', 'rules', 'run',
  'runner', 'running', 'runs', 'runtime', 'rust', 'safe', 'safety', 'said', 'same', 'sample', 'sandbox', 'save',
  'saved', 'saving', 'say', 'says', 'scale', 'scan', 'scanned', 'scene', 'schedule', 'scheduled', 'schema', 'scope',
  'score', 'scratch', 'screen', 'screenshot', 'screenshots', 'script', 'scripts', 'scroll', 'search', 'second',
  'seconds', 'secret', 'section', 'secure', 'see', 'seed', 'seek', 'seem', 'seems', 'seen', 'select', 'selected',
  'selection', 'self', 'send', 'sending', 'sends', 'sense', 'sent', 'sentence', 'separate', 'sequence', 'series',
  'server', 'service', 'session', 'set', 'sets', 'setting', 'settings', 'settle', 'setup', 'seven', 'several', 'shadow',
  'shape', 'share', 'shared', 'sharp', 'she', 'sheet', 'shell', 'shift', 'ship', 'short', 'shortcut', 'shot', 'should',
  'show', 'showing', 'shown', 'shows', 'shrink', 'side', 'sidebar', 'sign', 'signal', 'silent', 'similar', 'simple',
  'since', 'single', 'site', 'six', 'size', 'skill', 'skills', 'skip', 'skipped', 'slate', 'sleep', 'slice', 'slide',
  'slider', 'slim', 'slip', 'slow', 'small', 'smaller', 'smart', 'smooth', 'snap', 'snapshot', 'so', 'socket', 'soft',
  'software', 'solid', 'solve', 'some', 'someone', 'something', 'sometimes', 'soon', 'sort', 'sound', 'sounds', 'source',
  'space', 'spacing', 'span', 'speak', 'speaker', 'speaking', 'spec', 'special', 'specific', 'speech', 'speed', 'spell',
  'spelling', 'spend', 'split', 'spot', 'spring', 'square', 'stable', 'stack', 'stage', 'stand', 'standard', 'star',
  'start', 'started', 'starting', 'starts', 'state', 'static', 'stats', 'status', 'stay', 'stays', 'steer', 'step',
  'steps', 'stick', 'still', 'stone', 'stop', 'stopped', 'storage', 'store', 'stored', 'story', 'straight', 'stream',
  'streaming', 'strict', 'string', 'strip', 'stroke', 'strong', 'structure', 'stuck', 'stuff', 'style', 'styles', 'sub',
  'subject', 'submit', 'subtle', 'success', 'such', 'suggest', 'suggestion', 'suite', 'summary', 'super', 'support',
  'supported', 'sure', 'surface', 'swap', 'swarm', 'switch', 'symbol', 'sync', 'synced', 'system', 'tab', 'table',
  'tabs', 'tag', 'tail', 'take', 'taken', 'takes', 'taking', 'talk', 'talking', 'tank', 'tanker', 'tap', 'target',
  'task', 'tasks', 'team', 'tell', 'temp', 'template', 'ten', 'term', 'terminal', 'terms', 'test', 'tested', 'testing',
  'tests', 'text', 'than', 'thank', 'thanks', 'that', 'the', 'their', 'them', 'theme', 'themes', 'then', 'there',
  'these', 'they', 'thick', 'thin', 'thing', 'things', 'think', 'thinking', 'third', 'this', 'those', 'though',
  'thought', 'thoughts', 'three', 'threshold', 'through', 'throw', 'thumb', 'tick', 'tight', 'tile', 'time', 'timeline',
  'timeout', 'timer', 'times', 'timestamp', 'tiny', 'tip', 'title', 'to', 'today', 'todo', 'todos', 'together', 'toggle',
  'token', 'tokens', 'told', 'tone', 'too', 'took', 'tool', 'toolbar', 'tools', 'tooltip', 'top', 'total', 'touch',
  'toward', 'towards', 'track', 'trade', 'train', 'trained', 'training', 'transcribe', 'transcript', 'transfer',
  'transform', 'transition', 'translate', 'transparent', 'tray', 'treat', 'tree', 'trend', 'trigger', 'trim', 'true',
  'trust', 'try', 'trying', 'tune', 'turn', 'turns', 'two', 'type', 'typed', 'types', 'typing', 'ui', 'ultra', 'um',
  'uh', 'unable', 'under', 'understand', 'undo', 'unfold', 'unified', 'unit', 'unknown', 'unless', 'unlock', 'unpin',
  'unread', 'unsafe', 'unset', 'until', 'up', 'update', 'updated', 'updates', 'upgrade', 'upload', 'upon', 'upper',
  'url', 'us', 'usage', 'use', 'used', 'useful', 'user', 'users', 'uses', 'using', 'usual', 'usually', 'utility',
  'valid', 'validate', 'value', 'values', 'var', 'variant', 'vault', 'vendor', 'verb', 'verify', 'version', 'vertical',
  'very', 'via', 'video', 'view', 'viewer', 'visible', 'visual', 'voice', 'volume', 'wait', 'waiting', 'wake', 'walk',
  'wall', 'want', 'wanted', 'wants', 'warm', 'warn', 'warning', 'was', 'watch', 'water', 'wave', 'waves', 'way', 'ways',
  'we', 'weak', 'web', 'website', 'webview', 'week', 'weekly', 'weight', 'weights', 'weird', 'welcome', 'well', 'went',
  'were', 'west', 'what', 'whatever', 'when', 'where', 'whether', 'which', 'while', 'white', 'who', 'whole', 'why',
  'wide', 'wider', 'width', 'wiki', 'will', 'win', 'window', 'windows', 'winter', 'wire', 'wish', 'with', 'within',
  'without', 'word', 'wording', 'words', 'work', 'worked', 'worker', 'working', 'works', 'workspace', 'world', 'worry',
  'worse', 'worst', 'worth', 'would', 'wrap', 'wrapper', 'write', 'writing', 'written', 'wrong', 'wrote', 'year',
  'years', 'yellow', 'yes', 'yet', 'you', 'your', 'yourself', 'zero', 'zone', 'zoom',
  // Common German words
  'aber', 'abschnitt', 'alle', 'alles', 'als', 'also', 'alt', 'am', 'an', 'andere', 'anders', 'anfang', 'angebote',
  'antwort', 'arbeit', 'auch', 'auf', 'aufbau', 'aus', 'bauteil', 'bei', 'beide', 'beim', 'beispiel', 'bereits',
  'besser', 'bild', 'bin', 'bis', 'bitte', 'bleibt', 'brauchen', 'da', 'dabei', 'dadurch', 'dafür', 'damit', 'danach',
  'danke', 'dann', 'darauf', 'darin', 'das', 'dass', 'datei', 'dateien', 'daten', 'davon', 'dazu', 'dein', 'deine',
  'dem', 'den', 'denn', 'der', 'deren', 'des', 'deshalb', 'deutsch', 'dich', 'die', 'diese', 'diesem', 'diesen',
  'dieser', 'dieses', 'ding', 'dir', 'doch', 'dort', 'drei', 'du', 'durch', 'eben', 'echt', 'eigentlich', 'ein',
  'eine', 'einem', 'einen', 'einer', 'eines', 'einfach', 'einige', 'einmal', 'eins', 'ende', 'entwurf', 'er', 'erst',
  'erste', 'es', 'etwa', 'etwas', 'euch', 'euer', 'fall', 'falls', 'fast', 'fehler', 'fertig', 'fest', 'finden',
  'findet', 'folge', 'frage', 'fragen', 'frei', 'früh', 'fünf', 'für', 'ganz', 'gar', 'geben', 'gebaut', 'gegen',
  'gehen', 'geht', 'genau', 'gerade', 'gern', 'gerne', 'gesamt', 'gestern', 'gibt', 'ging', 'gleich', 'groß', 'große',
  'grund', 'gut', 'gute', 'haben', 'habe', 'habt', 'hallo', 'halt', 'hat', 'hatte', 'hatten', 'häufig', 'heißt',
  'heute', 'hier', 'hilfe', 'hin', 'hinter', 'hoch', 'ich', 'idee', 'ihm', 'ihn', 'ihnen', 'ihr', 'ihre', 'im', 'immer',
  'in', 'indem', 'inhalt', 'ins', 'ist', 'ja', 'jahr', 'jahre', 'je', 'jede', 'jeder', 'jedes', 'jedoch', 'jemand',
  'jetzt', 'kam', 'kann', 'kannst', 'kein', 'keine', 'keinem', 'keinen', 'keiner', 'klar', 'klein', 'kleine', 'kommen',
  'kommt', 'können', 'könnte', 'kurz', 'lag', 'lang', 'lange', 'lassen', 'lässt', 'laufen', 'läuft', 'leben', 'leer',
  'legen', 'leicht', 'leider', 'lesen', 'leser', 'letzte', 'leute', 'liegen', 'liegt', 'links', 'liste', 'los',
  'machen', 'macht', 'mal', 'man', 'manche', 'mehr', 'mein', 'meine', 'meinem', 'meinen', 'meiner', 'meist', 'mensch',
  'mich', 'mir', 'mit', 'mitte', 'möchte', 'möglich', 'monat', 'monate', 'morgen', 'muss', 'müssen', 'musst', 'nach',
  'nächste', 'nacht', 'nah', 'name', 'nämlich', 'natürlich', 'neben', 'nehmen', 'nein', 'neu', 'neue', 'neuen', 'neuer',
  'neues', 'nicht', 'nichts', 'nie', 'nimmt', 'noch', 'normal', 'nun', 'nur', 'ob', 'oben', 'obwohl', 'oder', 'oft',
  'ohne', 'okay', 'paar', 'pappe', 'passt', 'platz', 'preis', 'problem', 'projekt', 'projekte', 'punkt', 'recht',
  'rechts', 'reden', 'regel', 'rein', 'richtig', 'rund', 'sache', 'sagen', 'sagt', 'sah', 'schaffen', 'schauen',
  'scheint', 'schlecht', 'schließen', 'schluss', 'schnell', 'schon', 'schön', 'schreiben', 'schritt', 'schwer', 'sechs',
  'sehen', 'sehr', 'sei', 'sein', 'seine', 'seinem', 'seinen', 'seiner', 'seit', 'seite', 'selbst', 'setzen', 'sich',
  'sicher', 'sie', 'sieben', 'sieht', 'sind', 'sinn', 'sitzen', 'so', 'sobald', 'sofort', 'sogar', 'solch', 'soll',
  'sollen', 'sollte', 'somit', 'sondern', 'sonst', 'sowie', 'spät', 'später', 'spiel', 'sprache', 'stand', 'stark',
  'statt', 'stehen', 'steht', 'stelle', 'stellen', 'stimmt', 'stück', 'stunde', 'stunden', 'suchen', 'system', 'systeme',
  'systemen', 'tag', 'tage', 'tatsächlich', 'teil', 'teile', 'teilen', 'text', 'thema', 'tief', 'toll', 'trotz',
  'trotzdem', 'tun', 'tut', 'über', 'überall', 'überhaupt', 'übrigens', 'uhr', 'um', 'und', 'uns', 'unser', 'unsere',
  'unten', 'unter', 'viel', 'viele', 'vielleicht', 'vier', 'voll', 'vom', 'von', 'vor', 'vorbei', 'vorher', 'vorn',
  'während', 'wahr', 'wann', 'war', 'wäre', 'waren', 'warum', 'was', 'wechsel', 'weder', 'weg', 'wegen', 'weil', 'weiß',
  'weit', 'weiter', 'weitere', 'welche', 'welcher', 'welches', 'welt', 'wenig', 'wenige', 'weniger', 'wenn', 'wer',
  'werden', 'wird', 'wir', 'wirklich', 'wissen', 'wo', 'woche', 'wochen', 'woher', 'wohin', 'wohl', 'wollen', 'wollte',
  'wort', 'wörter', 'wurde', 'würde', 'wurden', 'zahl', 'zehn', 'zeigen', 'zeigt', 'zeit', 'ziel', 'ziemlich', 'zu',
  'zuerst', 'zugleich', 'zuletzt', 'zum', 'zur', 'zurück', 'zusammen', 'zwar', 'zwei', 'zweite', 'zwischen',
  'äh', 'ähm', 'hm', 'hmm',
]);

// Protected spans inside prose that must never be modified: fenced code, inline code, URLs, emails, paths, @mentions, /commands.
const PROTECTED_RE = /```[\s\S]*?(?:```|$)|`[^`\r\n]+`|https?:\/\/[^\s<>()]+|\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b|(?:[A-Za-z]:\\|\/(?:[\w.-]+\/)+)[^\s<>()]+|(?:^|(?<=\s))[@/][A-Za-z0-9._:/-]+/g;
const WORD_RE = /[\p{L}\p{N}]+(?:['’][\p{L}]+)?/gu;
const PART_RE = /[\p{L}\p{N}]+/gu;

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function foldAscii(str: string): string {
  return String(str || '')
    .replace(/ß/g, 'ss')
    .replace(/ä/gi, 'ae')
    .replace(/ö/gi, 'oe')
    .replace(/ü/gi, 'ue')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function consonantKey(pKey: string): string {
  if (!pKey) return '';
  return pKey[0] + pKey.slice(1).replace(/[aeiou]/g, '');
}

function damerauDistance(a: string, b: string, max: number = 4): number {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > max) return max + 1;
  if (a === b) return 0;
  let prev2 = new Array<number>(n + 1).fill(0);
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  let curr = new Array<number>(n + 1).fill(0);
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    let rowMin = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, prev2[j - 2] + 1);
      }
      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > max) return max + 1;
    [prev2, prev, curr] = [prev, curr, prev2];
  }
  return prev[n];
}

function normalizedSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const maxLen = Math.max(a.length, b.length);
  if (!maxLen) return 0;
  const maxDist = Math.min(6, Math.ceil(maxLen * 0.45));
  const dist = damerauDistance(a, b, maxDist);
  if (dist > maxDist) return 0;
  return 1 - dist / maxLen;
}

function hasDistinctiveCasingOrForm(term: string): boolean {
  if (/[a-z][A-Z]/.test(term)) return true; // camelCase or PascalCase with internal capital (aiChatPanel, GitHub, CurseForge)
  if (/^[A-Z0-9]{3,}$/.test(term) && /[A-Z]/.test(term)) return true; // ALL-CAPS acronym >= 3 (DDR5, RTX, MCP, WIP)
  if (/[\p{L}\p{N}][-.+/_][\p{L}\p{N}]/u.test(term)) return true; // hyphenated/dotted technical name (sherpa-onnx, whisper.cpp)
  if (/\p{L}\d|\d\p{L}/u.test(term)) return true; // alphanumeric code/model (v3, Nova3, H2O, DDR5)
  if (/[äöüÄÖÜßéèêàáâçñíìîóòôúùû]/.test(term)) return true; // non-ASCII diacritics (München, Gehäuse)
  return false;
}

function isCommonWord(word: string): boolean {
  const lower = word.toLowerCase();
  return COMMON_WORDS.has(lower) || COMMON_WORDS.has(foldAscii(lower));
}

function compileAlias(misheard: string, term: string): CompiledAlias | null {
  const from = String(misheard || '').replace(/\s+/g, ' ').trim();
  const to = String(term || '').replace(/\s+/g, ' ').trim();
  if (!from || !to || from.length < 2 || from.toLowerCase() === to.toLowerCase()) return null;
  const body = from.split(/\s+/).map(escapeRegExp).join('\\s+');
  // Match whole words/phrases and optionally preserve trailing possessive ('s / ’s).
  const re = new RegExp(`(?<![\\p{L}\\p{N}_])(${body})(['’]s)?(?![\\p{L}\\p{N}_])`, 'giu');
  return { misheard: from, term: to, re };
}

function compileTerm(raw: string | DictionaryTermInput, rank: number): CompiledTerm | null {
  const term = String(typeof raw === 'string' ? raw : raw?.term || '').replace(/\s+/g, ' ').trim();
  if (!term || term.length < 3 || /^\d+$/.test(term)) return null;
  const source = typeof raw === 'string' ? 'manual' : String(raw?.source || 'manual');
  const parts = term.match(PART_RE) || [];
  if (!parts.length || parts.length > 4) return null;
  const partLowers = parts.map((p) => p.toLowerCase());
  const partPhons = parts.map((p) => phoneticKey(p));
  const joinedLower = partLowers.join('');
  if (joinedLower.length < 3) return null;
  const joinedAscii = foldAscii(joinedLower);
  const joinedPhon = phoneticKey(joinedLower);
  const joinedCons = consonantKey(joinedPhon);
  const singleCommon = parts.length === 1 && isCommonWord(parts[0]);
  const allPartsCommon = parts.every((p) => isCommonWord(p));
  return {
    term,
    source,
    rank,
    parts,
    partLowers,
    partPhons,
    joinedLower,
    joinedAscii,
    joinedPhon,
    joinedCons,
    distinctiveCasing: hasDistinctiveCasingOrForm(term),
    isCommonTerm: singleCommon,
    allPartsCommon,
  };
}

function tokenizeSegment(text: string): TokenInfo[] {
  const tokens: TokenInfo[] = [];
  WORD_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = WORD_RE.exec(text)) !== null) {
    const raw = match[0];
    const { stem, suffix } = splitPossessive(raw);
    const rawLower = stem.toLowerCase();
    const folded = foldAscii(rawLower);
    const phon = phoneticKey(stem);
    tokens.push({
      raw,
      start: match.index,
      end: match.index + raw.length,
      stem,
      suffix,
      rawLower,
      folded,
      phon,
      cons: consonantKey(phon),
      isCommon: isCommonWord(stem),
    });
  }
  return tokens;
}

function isMergeableGap(text: string, prevEnd: number, nextStart: number): boolean {
  const gap = text.slice(prevEnd, nextStart);
  return gap === '-' || /^\s+$/.test(gap);
}

/**
 * Builds a reusable live dictionary & phonetic corrector for a recording session.
 * Indexing happens once per recording (< 1 ms); each `correct(text)` call is O(tokens).
 */
function createLiveDictionaryCorrector({ terms = [], aliases = [], maxTerms = 2500 }: CorrectorOptions = {}): LiveDictionaryCorrector {
  const compiledAliases: CompiledAlias[] = [];
  const seenAlias = new Set<string>();
  for (const pair of aliases || []) {
    if (!Array.isArray(pair) || pair.length < 2) continue;
    const compiled = compileAlias(pair[0], pair[1]);
    if (!compiled) continue;
    const k = compiled.misheard.toLowerCase();
    if (seenAlias.has(k)) continue;
    seenAlias.add(k);
    compiledAliases.push(compiled);
  }
  compiledAliases.sort((a, b) => b.misheard.length - a.misheard.length);

  const compiledTerms: CompiledTerm[] = [];
  const seenTerm = new Set<string>();
  const exactTermSet = new Set<string>();
  for (let i = 0; i < (terms || []).length && compiledTerms.length < maxTerms; i++) {
    const compiled = compileTerm(terms[i], i);
    if (!compiled) continue;
    const k = compiled.term.toLowerCase();
    if (seenTerm.has(k)) continue;
    seenTerm.add(k);
    exactTermSet.add(k);
    compiledTerms.push(compiled);
  }

  const singleTerms = compiledTerms.filter((t) => t.parts.length === 1);
  const byJoinedLower = new Map<string, CompiledTerm>();
  const byJoinedAscii = new Map<string, CompiledTerm>();
  const singleByPhon = new Map<string, CompiledTerm[]>();
  const multiByJoinedPhon = new Map<string, CompiledTerm[]>();
  // Index multi-word terms by (partCount, partLower) and (partCount, partPhon) so lookups stay O(1) even at 2500+ terms.
  const multiByExactPart = new Map<string, CompiledTerm[]>();
  const multiByPhonPart = new Map<string, CompiledTerm[]>();

  const addBucket = (map: Map<string, CompiledTerm[]>, key: string, entry: CompiledTerm) => {
    let bucket = map.get(key);
    if (!bucket) {
      bucket = [];
      map.set(key, bucket);
    }
    bucket.push(entry);
  };

  for (const entry of compiledTerms) {
    if (!byJoinedLower.has(entry.joinedLower)) byJoinedLower.set(entry.joinedLower, entry);
    if (!byJoinedAscii.has(entry.joinedAscii)) byJoinedAscii.set(entry.joinedAscii, entry);
    if (entry.parts.length === 1) {
      if (entry.joinedPhon) addBucket(singleByPhon, entry.joinedPhon, entry);
    } else {
      const len = entry.parts.length;
      const seenExact = new Set<string>();
      const seenPhon = new Set<string>();
      for (let k = 0; k < len; k++) {
        const pFold = foldAscii(entry.partLowers[k]);
        const ek = `${len}|${k}|${pFold}`;
        if (pFold && !seenExact.has(ek)) {
          seenExact.add(ek);
          addBucket(multiByExactPart, ek, entry);
        }
        const pPhon = entry.partPhons[k];
        const pk = `${len}|${k}|${pPhon}`;
        if (pPhon && !seenPhon.has(pk)) {
          seenPhon.add(pk);
          addBucket(multiByPhonPart, pk, entry);
        }
      }
    }
    if (entry.joinedPhon.length >= 6) addBucket(multiByJoinedPhon, entry.joinedPhon, entry);
  }

  // Bucket single-token phonetic distance candidates by initial phonetic character for sub-ms scaling across 2,500+ terms.
  const singlePhonByFirstChar = new Map<string, CompiledTerm[]>();
  for (const entry of singleTerms) {
    if (entry.isCommonTerm) continue;
    const minLen = entry.source === 'scan' ? 6 : 4;
    if (entry.joinedLower.length < minLen || entry.joinedPhon.length < 5) continue;
    addBucket(singlePhonByFirstChar, entry.joinedPhon[0], entry);
  }

  function applyAliasesToSegment(segment: string): string {
    if (!compiledAliases.length || !segment.trim()) return segment;
    let out = segment;
    for (const alias of compiledAliases) {
      out = out.replace(alias.re, (_full, _word, possessive) => `${alias.term}${possessive || ''}`);
    }
    return out;
  }

  function matchMultiWindow(tokens: TokenInfo[], start: number, len: number): { replacement: string; score: number } | null {
    const slice = tokens.slice(start, start + len);
    const trailingSuffix = slice[len - 1].suffix;
    const windowLowers = slice.map((t) => t.rawLower);
    const windowJoinedLower = windowLowers.join('');
    const windowJoinedAscii = slice.map((t) => t.folded).join('');

    // 1. Exact joined match (split compound like `on shape` -> `Onshape`, `ai chat panel` -> `aiChatPanel`,
    //    `clanker d` -> `clankerd`, `hochschule muenchen` -> `Hochschule München`, `nano banana` -> `Nano Banana`).
    const exactEntry = byJoinedLower.get(windowJoinedLower) || byJoinedAscii.get(windowJoinedAscii);
    if (exactEntry && !(exactEntry.parts.length === 1 && exactEntry.isCommonTerm)) {
      const isExactSameWords = exactEntry.parts.length === len
        && exactEntry.partLowers.every((p, idx) => p === windowLowers[idx] || foldAscii(p) === slice[idx].folded);
      // Do not force-capitalize an all-common scanned multi-word phrase like "Permanent Fix".
      const allowExact = exactEntry.parts.length !== len
        || exactEntry.distinctiveCasing
        || exactEntry.source !== 'scan'
        || !exactEntry.allPartsCommon;
      if (allowExact && (isExactSameWords || exactEntry.parts.length === 1 || exactEntry.parts.length !== len)) {
        return { replacement: `${exactEntry.term}${trailingSuffix}`, score: 100 };
      }
    }

    // 2. Same-word-count phonetic phrase match (e.g. `Tanker UI` -> `Clanker UI`, `Sherpa Onyx` -> `sherpa-onnx`,
    //    `Alexander Ettle` -> `Alexander Ettl`, `Tanker Controller` -> `Clanker Controller`).
    //    Candidate lookup uses exact/phonetic positional anchor buckets (every valid match requires >= 1 anchor).
    const candidateSet = new Set<CompiledTerm>();
    for (let k = 0; k < len; k++) {
      const exactHits = multiByExactPart.get(`${len}|${k}|${slice[k].folded}`);
      if (exactHits) for (const hit of exactHits) candidateSet.add(hit);
      if (slice[k].phon) {
        const phonHits = multiByPhonPart.get(`${len}|${k}|${slice[k].phon}`);
        if (phonHits) for (const hit of phonHits) candidateSet.add(hit);
      }
    }
    let best: { replacement: string; score: number } | null = null;
    if (candidateSet.size) {
      for (const entry of candidateSet) {
        if (entry.allPartsCommon && entry.source === 'scan' && !entry.distinctiveCasing) continue;
        let hasAnchor = false;
        let hasLongWord = false;
        let simSum = 0;
        let ok = true;
        for (let k = 0; k < len; k++) {
          const tok = slice[k];
          const pLower = entry.partLowers[k];
          const pPhon = entry.partPhons[k];
          if (pLower.length >= 4 || tok.rawLower.length >= 4) hasLongWord = true;
          if (tok.rawLower === pLower || tok.folded === foldAscii(pLower)) {
            hasAnchor = true;
            simSum += 1;
            continue;
          }
          if (tok.phon && pPhon && tok.phon === pPhon && normalizedSimilarity(tok.folded, foldAscii(pLower)) >= 0.55) {
            if (pLower.length >= 3) hasAnchor = true;
            simSum += 0.95;
            continue;
          }
          // Non-exact part must still be phonetically close (and never turn an unrelated short word into a long one).
          const phonSim = normalizedSimilarity(tok.phon, pPhon);
          const rawSim = normalizedSimilarity(tok.folded, foldAscii(pLower));
          const combined = Math.max(phonSim, rawSim);
          if (combined < 0.65 || Math.min(tok.rawLower.length, pLower.length) < 3) {
            ok = false;
            break;
          }
          simSum += combined;
        }
        if (!ok || !hasAnchor || !hasLongWord) continue;
        const avg = simSum / len;
        if (avg < 0.8) continue;
        const score = avg * 10 - entry.rank * 0.001 + (entry.source !== 'scan' ? 0.25 : 0);
        if (!best || score > best.score) best = { replacement: `${entry.term}${trailingSuffix}`, score };
      }
    }

    // 3. Joined phonetic match across split compounds (e.g. `anti graviti` -> `Antigravity`, `clanker dee` -> `clankerd`).
    if (!best) {
      const windowPhon = phoneticKey(windowJoinedLower);
      const joinedHits = windowPhon.length >= 6 ? multiByJoinedPhon.get(windowPhon) : null;
      if (joinedHits?.length) {
        for (const entry of joinedHits) {
          if (entry.isCommonTerm || (entry.allPartsCommon && entry.source === 'scan')) continue;
          if (Math.abs(entry.parts.length - len) > 1) continue;
          const rawSim = normalizedSimilarity(windowJoinedAscii, entry.joinedAscii);
          if (rawSim < 0.72) continue;
          const score = rawSim * 9 - entry.rank * 0.001 + (entry.source !== 'scan' ? 0.25 : 0);
          if (!best || score > best.score) best = { replacement: `${entry.term}${trailingSuffix}`, score };
        }
      }
    }

    return best;
  }

  function matchSingleToken(tok: TokenInfo): string | null {
    // 1. Exact spelling (or ASCII-folded umlaut) normalization.
    const exactEntry = byJoinedLower.get(tok.rawLower) || byJoinedAscii.get(tok.folded);
    if (exactEntry && exactEntry.parts.length === 1) {
      if (tok.stem === exactEntry.term) return null; // already exact
      const allowRecase = exactEntry.distinctiveCasing
        || (!exactEntry.isCommonTerm && !tok.isCommon && exactEntry.source !== 'scan')
        || (!exactEntry.isCommonTerm && !tok.isCommon && tok.folded === exactEntry.joinedAscii && tok.rawLower !== exactEntry.joinedLower);
      if (allowRecase) return `${exactEntry.term}${tok.suffix}`;
      return null;
    }

    // Never phonetically overwrite common English/German words or short tokens.
    if (tok.isCommon || tok.stem.length < 4 || exactTermSet.has(tok.rawLower)) return null;

    let best: { term: string; score: number } | null = null;

    // 2a. Exact phonetic key bucket (`Parakit` -> `Parakeet`, `Klaude` -> `Claude`, `Ettle` -> `Ettl`, `Wabenpape` -> `Wabenpappe`).
    const exactPhonBucket = tok.phon ? singleByPhon.get(tok.phon) : null;
    if (exactPhonBucket?.length) {
      for (const entry of exactPhonBucket) {
        if (entry.isCommonTerm) continue;
        const minLen = entry.source === 'scan' ? 6 : 4;
        if (entry.joinedLower.length < minLen) continue;
        if (Math.abs(tok.folded.length - entry.joinedAscii.length) > 3) continue;
        const rawSim = normalizedSimilarity(tok.folded, entry.joinedAscii);
        if (rawSim < 0.58) continue;
        const score = 10 + rawSim * 4 - entry.rank * 0.001 + (entry.source !== 'scan' ? 0.5 : 0);
        if (!best || score > best.score) best = { term: entry.term, score };
      }
    }

    // 2b. Distance-1 (or distance-2 on long >=9-char terms) phonetic match with same initial sound & consonant agreement
    //     (`technomatrix` -> `Tecnomatix`, `clankard` -> `clankerd`).
    if (!best && tok.phon.length >= 5) {
      const firstBucket = singlePhonByFirstChar.get(tok.phon[0]);
      if (firstBucket?.length) {
        for (const entry of firstBucket) {
          const maxPhonDist = tok.phon.length >= 9 && entry.joinedPhon.length >= 9 ? 2 : 1;
          if (Math.abs(tok.phon.length - entry.joinedPhon.length) > maxPhonDist) continue;
          const pDist = damerauDistance(tok.phon, entry.joinedPhon, maxPhonDist);
          if (pDist > maxPhonDist) continue;
          if (damerauDistance(tok.cons, entry.joinedCons, maxPhonDist) > maxPhonDist) continue;
          const rawSim = normalizedSimilarity(tok.folded, entry.joinedAscii);
          if (rawSim < (maxPhonDist > 1 ? 0.75 : 0.72)) continue;
          const score = (9 - pDist) + rawSim * 4 - entry.rank * 0.001 + (entry.source !== 'scan' ? 0.5 : 0);
          if (!best || score > best.score) best = { term: entry.term, score };
        }
      }
    }

    return best ? `${best.term}${tok.suffix}` : null;
  }

  function correctProseSegment(segment: string): string {
    const afterAliases = applyAliasesToSegment(segment);
    if (!compiledTerms.length || !afterAliases.trim()) return afterAliases;
    const tokens = tokenizeSegment(afterAliases);
    if (!tokens.length) return afterAliases;

    const pieces: string[] = [];
    let cursor = 0;
    let i = 0;

    while (i < tokens.length) {
      let matchedLen = 0;
      let replacement: string | null = null;

      // Try multi-token windows (4 down to 2) only when separated by spaces or single hyphens.
      const maxWin = Math.min(4, tokens.length - i);
      for (let len = maxWin; len >= 2; len--) {
        let contiguous = true;
        for (let k = 0; k < len - 1; k++) {
          if (!isMergeableGap(afterAliases, tokens[i + k].end, tokens[i + k + 1].start)) {
            contiguous = false;
            break;
          }
        }
        if (!contiguous) continue;
        const hit = matchMultiWindow(tokens, i, len);
        if (hit) {
          matchedLen = len;
          replacement = hit.replacement;
          break;
        }
      }

      if (replacement && matchedLen > 0) {
        const spanStart = tokens[i].start;
        const spanEnd = tokens[i + matchedLen - 1].end;
        const originalSpan = afterAliases.slice(spanStart, spanEnd);
        if (originalSpan !== replacement) {
          pieces.push(afterAliases.slice(cursor, spanStart), replacement);
          cursor = spanEnd;
        }
        i += matchedLen;
        continue;
      }

      const single = matchSingleToken(tokens[i]);
      if (single && single !== tokens[i].raw) {
        pieces.push(afterAliases.slice(cursor, tokens[i].start), single);
        cursor = tokens[i].end;
      }
      i += 1;
    }

    if (!pieces.length) return afterAliases;
    pieces.push(afterAliases.slice(cursor));
    return pieces.join('');
  }

  function correct(text: string): string {
    const input = String(text || '');
    if (!input.trim() || (!compiledTerms.length && !compiledAliases.length)) return input;
    const out: string[] = [];
    let lastIndex = 0;
    PROTECTED_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = PROTECTED_RE.exec(input)) !== null) {
      if (match.index > lastIndex) out.push(correctProseSegment(input.slice(lastIndex, match.index)));
      out.push(match[0]);
      lastIndex = match.index + match[0].length;
    }
    if (lastIndex < input.length) out.push(correctProseSegment(input.slice(lastIndex)));
    return out.join('');
  }

  return {
    correct,
    termCount: compiledTerms.length,
    aliasCount: compiledAliases.length,
  };
}

module.exports = {
  createLiveDictionaryCorrector,
  COMMON_WORDS,
};
