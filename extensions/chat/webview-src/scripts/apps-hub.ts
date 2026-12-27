(function () {
  'use strict';

  type Hub = Record<string, any>;
  const svg = (paths: string): string => `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
  const ICON = {
    search: svg('<circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/>'),
    check: svg('<path d="m3.5 8.5 3 3 6-7"/>'),
    plus: svg('<path d="M8 3v10M3 8h10"/>'),
    back: svg('<path d="M10 3.5 5.5 8l4.5 4.5"/>'),
    close: svg('<path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/>'),
    link: svg('<path d="M9.5 3.5h3v3M12.5 3.5 7.5 8.5M11 9.5v3H3.5V5h3"/>'),
    key: svg('<circle cx="5.5" cy="10.5" r="2.5"/><path d="m7.3 8.7 5.2-5.2M10.5 5.5l1.5 1.5"/>'),
    pin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path class="pin-head" d="M9.2 3.5h5.6l-.5 6 3.2 3.6H6.5l3.2-3.6z"/><path d="M12 13.1v7.4"/></svg>',
    file: svg('<path d="M4 2.5h5l3 3v8H4z"/><path d="M9 2.5v3h3"/>'),
  };
  const HARNESSES: ReadonlyArray<readonly [string, string]> = [
    ['claude', 'Claude'], ['codex', 'Codex'], ['gemini', 'Antigravity'], ['copilot', 'Copilot'], ['grok', 'Grok'], ['workspace', 'This project'],
  ];
  const HARNESS_LABEL: Record<string, string> = { ...Object.fromEntries(HARNESSES), 'claude-local': 'Claude · project' };
  const TABS: ReadonlyArray<readonly [string, string]> = [['discover', 'Discover'], ['installed', 'Connected'], ['plugins', 'Plugin store'], ['custom', 'Custom']];
  const esc = (value: unknown): string => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
  const initials = (name: string): string => {
    const words = String(name || '?').replace(/[^a-zA-Z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean);
    if (words.length > 1) return (words[0][0] + words[1][0]).toUpperCase();
    const w = words[0] || '?';
    return w.charAt(0).toUpperCase() + w.charAt(1).toLowerCase();
  };
  const hue = (name: string): number => [...String(name)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
  // Brand artwork and per-mark sources: apps/atlas/redesign/icons/SOURCES.md.
  // BRAND holds 24-unit single paths; GLYPH retains publisher geometry that needs more structure.
  // Other servers keep initials rather than borrowing a brand mark.
  const BRAND: Record<string, readonly [string, string]> = {
    gmail: ['EA4335', 'M24 5.457v13.909c0 .904-.732 1.636-1.636 1.636h-3.819V11.73L12 16.64l-6.545-4.91v9.273H1.636A1.636 1.636 0 0 1 0 19.366V5.457c0-2.023 2.309-3.178 3.927-1.964L5.455 4.64 12 9.548l6.545-4.91 1.528-1.145C21.69 2.28 24 3.434 24 5.457z'],
    googlecalendar: ['4285F4', 'M18.316 5.684H24v12.632h-5.684V5.684zM5.684 24h12.632v-5.684H5.684V24zM18.316 5.684V0H1.895A1.894 1.894 0 0 0 0 1.895v16.421h5.684V5.684h12.632zm-7.207 6.25v-.065c.272-.144.5-.349.687-.617s.279-.595.279-.982c0-.379-.099-.72-.3-1.025a2.05 2.05 0 0 0-.832-.714 2.703 2.703 0 0 0-1.197-.257c-.6 0-1.094.156-1.481.467-.386.311-.65.671-.793 1.078l1.085.452c.086-.249.224-.461.413-.633.189-.172.445-.257.767-.257.33 0 .602.088.816.264a.86.86 0 0 1 .322.703c0 .33-.12.589-.36.778-.24.19-.535.284-.886.284h-.567v1.085h.633c.407 0 .748.109 1.02.327.272.218.407.499.407.843 0 .336-.129.614-.387.832s-.565.327-.924.327c-.351 0-.651-.103-.897-.311-.248-.208-.422-.502-.521-.881l-1.096.452c.178.616.505 1.082.977 1.401.472.319.984.478 1.538.477a2.84 2.84 0 0 0 1.293-.291c.382-.193.684-.458.902-.794.218-.336.327-.72.327-1.149 0-.429-.115-.797-.344-1.105a2.067 2.067 0 0 0-.881-.689zm2.093-1.931l.602.913L15 10.045v5.744h1.187V8.446h-.827l-2.158 1.557zM22.105 0h-3.289v5.184H24V1.895A1.894 1.894 0 0 0 22.105 0zm-3.289 23.5l4.684-4.684h-4.684V23.5zM0 22.105C0 23.152.848 24 1.895 24h3.289v-5.184H0v3.289z'],
    atlassian: ['0052CC', 'M7.12 11.084a.683.683 0 00-1.16.126L.075 22.974a.703.703 0 00.63 1.018h8.19a.678.678 0 00.63-.39c1.767-3.65.696-9.203-2.406-12.52zM11.434.386a15.515 15.515 0 00-.906 15.317l3.95 7.9a.703.703 0 00.628.388h8.19a.703.703 0 00.63-1.017L12.63.38a.664.664 0 00-1.196.006z'],
    supabase: ['3FCF8E', 'M11.9 1.036c-.015-.986-1.26-1.41-1.874-.637L.764 12.05C-.33 13.427.65 15.455 2.409 15.455h9.579l.113 7.51c.014.985 1.259 1.408 1.873.636l9.262-11.653c1.093-1.375.113-3.403-1.645-3.403h-9.642z'],
    slack: ['4A154B', 'M5.042 15.165a2.528 2.528 0 0 1-2.52 2.523A2.528 2.528 0 0 1 0 15.165a2.527 2.527 0 0 1 2.522-2.52h2.52v2.52zM6.313 15.165a2.527 2.527 0 0 1 2.521-2.52 2.527 2.527 0 0 1 2.521 2.52v6.313A2.528 2.528 0 0 1 8.834 24a2.528 2.528 0 0 1-2.521-2.522v-6.313zM8.834 5.042a2.528 2.528 0 0 1-2.521-2.52A2.528 2.528 0 0 1 8.834 0a2.528 2.528 0 0 1 2.521 2.522v2.52H8.834zM8.834 6.313a2.528 2.528 0 0 1 2.521 2.521 2.528 2.528 0 0 1-2.521 2.521H2.522A2.528 2.528 0 0 1 0 8.834a2.528 2.528 0 0 1 2.522-2.521h6.312zM18.956 8.834a2.528 2.528 0 0 1 2.522-2.521A2.528 2.528 0 0 1 24 8.834a2.528 2.528 0 0 1-2.522 2.521h-2.522V8.834zM17.688 8.834a2.528 2.528 0 0 1-2.523 2.521 2.527 2.527 0 0 1-2.52-2.521V2.522A2.527 2.527 0 0 1 15.165 0a2.528 2.528 0 0 1 2.523 2.522v6.312zM15.165 18.956a2.528 2.528 0 0 1 2.523 2.522A2.528 2.528 0 0 1 15.165 24a2.527 2.527 0 0 1-2.52-2.522v-2.522h2.52zM15.165 17.688a2.527 2.527 0 0 1-2.52-2.523 2.526 2.526 0 0 1 2.52-2.52h6.313A2.527 2.527 0 0 1 24 15.165a2.528 2.528 0 0 1-2.522 2.523h-6.313z'],
    playwright: ['2EAD33', 'M23.996 7.462c-.056.837-.257 2.135-.716 3.85-.995 3.715-4.27 10.874-10.42 9.227-6.15-1.65-5.407-9.487-4.412-13.201.46-1.716.934-2.94 1.305-3.694.42-.853.846-.289 1.815.523.684.573 2.41 1.791 5.011 2.488 2.601.697 4.706.506 5.583.352 1.245-.219 1.897-.494 1.834.455Zm-9.807 3.863s-.127-1.819-1.773-2.286c-1.644-.467-2.613 1.04-2.613 1.04Zm4.058 4.539-7.769-2.172s.446 2.306 3.338 3.153c2.862.836 4.43-.98 4.43-.981Zm2.701-2.51s-.13-1.818-1.773-2.286c-1.644-.469-2.612 1.038-2.612 1.038ZM8.57 18.23c-4.749 1.279-7.261-4.224-8.021-7.08C.197 9.831.044 8.832.003 8.188c-.047-.73.455-.52 1.415-.354.677.118 2.3.261 4.308-.28a11.28 11.28 0 0 0 2.41-.956c-.058.197-.114.4-.17.61-.433 1.618-.827 4.055-.632 6.426-1.976.732-2.267 2.423-2.267 2.423l2.524-.715c.227 1.002.6 1.987 1.15 2.838a5.914 5.914 0 0 1-.171.049Zm-4.188-6.298c1.265-.333 1.363-1.631 1.363-1.631l-3.374.888s.745 1.076 2.01.743Z'],
  };
  const GLYPH: Record<string, readonly [string, string]> = {
    asana: ['#F06A6A', '<g stroke="none" fill="#fff" transform="scale(.75)"><path d="M23.1,8.1c0,3.8-3.1,6.9-7,6.9s-7-3.1-7-6.9c0-3.8,3.1-6.9,7-6.9S23.1,4.3,23.1,8.1C23.1,8.1,23.1,8.1,23.1,8.1z M7.1,16.7c-3.8,0-7,3.1-7,6.9s3.1,6.9,7,6.9s7-3.1,7-6.9S10.9,16.7,7.1,16.7C7.1,16.7,7.1,16.7,7.1,16.7z M25.1,16.7c-3.8,0-7,3.1-7,6.9s3.1,6.9,7,6.9s7-3.1,7-6.9S29,16.7,25.1,16.7C25.1,16.7,25.1,16.7,25.1,16.7z"/></g>'],
    github: ['#181717', '<g stroke="none" fill="#fff" transform="translate(0 0) scale(1.5)"><path d="M6.766 11.328c-2.063-.25-3.516-1.734-3.516-3.656 0-.781.281-1.625.75-2.188-.203-.515-.172-1.609.063-2.062.625-.078 1.468.25 1.968.703.594-.187 1.219-.281 1.985-.281.765 0 1.39.094 1.953.265.484-.437 1.344-.765 1.969-.687.218.422.25 1.515.046 2.047.5.593.766 1.39.766 2.203 0 1.922-1.453 3.375-3.547 3.64.531.344.89 1.094.89 1.954v1.625c0 .468.391.734.86.547C13.781 14.359 16 11.53 16 8.03 16 3.61 12.406 0 7.984 0 3.563 0 0 3.61 0 8.031a7.88 7.88 0 0 0 5.172 7.422c.422.156.828-.125.828-.547v-1.25c-.219.094-.5.156-.75.156-1.031 0-1.64-.562-2.078-1.609-.172-.422-.36-.672-.719-.719-.187-.015-.25-.093-.25-.187 0-.188.313-.328.625-.328.453 0 .844.281 1.25.86.313.452.64.655 1.031.655s.641-.14 1-.5c.266-.265.47-.5.657-.656"/></g>'],
    notion: ['#000000', '<g stroke="none" fill="none" transform="translate(0.514285714286 0) scale(0.0685714285714)"><path d="M21.056 15.0565L214.701 0.796296C238.481 -1.24326 244.599 0.122938 259.545 10.9802L321.359 54.4257C331.558 61.8966 334.958 63.9307 334.958 72.0749V310.358C334.958 325.292 329.518 334.124 310.498 335.475L85.6192 349.054C71.3416 349.735 64.5464 347.701 57.0693 338.19L11.5487 279.13C3.3919 268.259 0 260.126 0 250.61V38.8077C0 26.5954 5.44153 16.4088 21.056 15.0565Z" fill="white"/><path fill-rule="evenodd" clip-rule="evenodd" d="M214.701 0.796296L21.056 15.0565C5.44153 16.4088 0 26.5954 0 38.8077V250.61C0 260.126 3.3919 268.259 11.5487 279.13L57.0693 338.19C64.5464 347.701 71.3416 349.735 85.6192 349.054L310.498 335.475C329.518 334.124 334.958 325.292 334.958 310.358V72.0749C334.958 64.3554 331.904 62.1254 322.899 55.5518C322.404 55.1901 321.891 54.8153 321.359 54.4257L259.545 10.9802C244.599 0.122938 238.481 -1.24326 214.701 0.796296ZM90.718 68.1664C72.3581 69.4062 68.1862 69.6879 57.7599 61.2177L31.2457 40.1737C28.5415 37.4525 29.8978 34.0579 36.6871 33.3847L222.855 19.8061C238.478 18.4455 246.629 23.8852 252.747 28.635L284.678 51.7183C286.038 52.3944 289.429 56.4624 285.351 56.4624L93.0882 68.0071C92.2729 68.0614 91.4837 68.1147 90.719 68.1664L90.718 68.1664ZM69.3031 308.318V106.024C69.3031 97.2006 72.021 93.1245 80.1694 92.4398L300.977 79.5458C308.466 78.867 311.857 83.6223 311.857 92.4398V293.376C311.857 302.208 310.495 309.686 298.261 310.358L86.9643 322.584C74.7361 323.257 69.3031 319.19 69.3031 308.318ZM277.894 116.876C279.249 122.992 277.894 129.102 271.768 129.789L261.586 131.817V281.164C252.747 285.915 244.596 288.631 237.804 288.631C226.929 288.631 224.206 285.234 216.06 275.056L149.467 170.513V271.662L170.539 276.417C170.539 276.417 170.539 288.631 153.538 288.631L106.67 291.349C105.308 288.631 106.67 281.848 111.424 280.488L123.654 277.099V143.362L106.672 142.001C105.311 135.886 108.703 127.068 118.221 126.383L168.501 122.994L237.804 228.898V135.212L220.135 133.184C218.778 125.707 224.206 120.278 231.001 119.605L277.894 116.876Z" fill="black"/></g>'],
    linear: ['#5E6AD2', '<g stroke="none" fill="#fff" transform="translate(0 0) scale(0.24)"><path d="M1.22541 61.5228c-.2225-.9485.90748-1.5459 1.59638-.857L39.3342 97.1782c.6889.6889.0915 1.8189-.857 1.5964C20.0515 94.4522 5.54779 79.9485 1.22541 61.5228ZM.00189135 46.8891c-.01764375.2833.08887215.5599.28957165.7606L52.3503 99.7085c.2007.2007.4773.3075.7606.2896 2.3692-.1476 4.6938-.46 6.9624-.9259.7645-.157 1.0301-1.0963.4782-1.6481L2.57595 39.4485c-.55186-.5519-1.49117-.2863-1.648174.4782-.465915 2.2686-.77832 4.5932-.92588465 6.9624ZM4.21093 29.7054c-.16649.3738-.08169.8106.20765 1.1l64.77602 64.776c.2894.2894.7262.3742 1.1.2077 1.7861-.7956 3.5171-1.6927 5.1855-2.684.5521-.328.6373-1.0867.1832-1.5407L8.43566 24.3367c-.45409-.4541-1.21271-.3689-1.54074.1832-.99132 1.6684-1.88843 3.3994-2.68399 5.1855ZM12.6587 18.074c-.3701-.3701-.393-.9637-.0443-1.3541C21.7795 6.45931 35.1114 0 49.9519 0 77.5927 0 100 22.4073 100 50.0481c0 14.8405-6.4593 28.1724-16.7199 37.3375-.3903.3487-.984.3258-1.3542-.0443L12.6587 18.074Z"/></g>'],
    figma: ['#F24E1E', '<g stroke="none" fill="none" transform="translate(-7.415279732 -12.26540284) scale(0.03791469194)"><path fill-rule="evenodd" clip-rule="evenodd" d="M354.969 546.036C324.285 526.042 304 491.426 304 452.071C304 390.176 354.176 340 416.071 340H608.085C669.98 340 720.156 390.176 720.156 452.071C720.156 491.426 699.872 526.042 669.187 546.036C699.872 566.03 720.156 600.647 720.156 640.001C720.156 701.896 669.98 752.072 608.085 752.072H606.042C576.784 752.072 550.144 740.86 530.185 722.498V826.907C530.185 889.494 478.911 940 416.579 940C354.811 940 304 889.951 304 827.929C304 788.575 324.284 753.959 354.967 733.965C324.284 713.971 304 679.355 304 640.001C304 600.647 324.285 566.03 354.969 546.036ZM530.185 640.001C530.185 681.896 564.148 715.858 606.042 715.858H608.085C649.98 715.858 683.942 681.896 683.942 640.001C683.942 598.106 649.98 564.144 608.085 564.144H606.042C564.148 564.144 530.185 598.106 530.185 640.001ZM493.971 564.144H416.071C374.176 564.144 340.214 598.106 340.214 640.001C340.214 681.811 374.039 715.72 415.816 715.858L415.935 715.858L493.971 715.858V564.144ZM416.071 752.072C415.986 752.072 415.901 752.072 415.816 752.072C374.039 752.209 340.214 786.119 340.214 827.929C340.214 869.697 374.557 903.786 416.579 903.786C459.165 903.786 493.971 869.24 493.971 826.907V752.072H416.071ZM493.971 527.928H416.071C374.176 527.928 340.214 493.966 340.214 452.071C340.214 410.176 374.176 376.214 416.071 376.214H493.971V527.928ZM608.085 527.928H530.185V376.214H608.085C649.98 376.214 683.942 410.176 683.942 452.071C683.942 493.966 649.98 527.928 608.085 527.928Z" fill="white"/></g>'],
    jira: ['#0052CC', '<g stroke="none" fill="none" transform="translate(-5.445982643 -7.141755353) scale(0.3738077324)"><g transform="translate(-162 -278)"><path d="M197.897 340.094H192.487C184.329 340.094 178.477 335.097 178.477 327.78H207.562C209.07 327.78 210.045 328.85 210.045 330.367V359.636C202.774 359.636 197.897 353.746 197.897 345.537V340.094ZM212.262 325.549H206.853C198.695 325.549 192.842 320.641 192.842 313.324H221.928C223.435 313.324 224.499 314.306 224.499 315.823V345.091C217.228 345.091 212.262 339.201 212.262 330.992V325.549ZM226.716 311.093H221.307C213.149 311.093 207.296 306.096 207.296 298.779H236.382C237.889 298.779 238.865 299.85 238.865 301.278V330.546C231.593 330.546 226.716 324.657 226.716 316.447V311.093Z" fill="white"/></g></g>'],
    confluence: ['#172B4D', '<g stroke="none" fill="none" transform="translate(-9.998362363 -10.07256433) scale(0.4594142608)"><g transform="translate(-162 -906)"><path d="M231.479 963.06C216.666 955.897 212.338 954.827 206.097 954.827C198.773 954.827 192.532 957.873 186.956 966.436L186.04 967.835C185.291 968.988 185.125 969.4 185.125 969.894C185.125 970.388 185.375 970.799 186.29 971.376L195.694 977.221C196.193 977.55 196.61 977.715 197.026 977.715C197.525 977.715 197.858 977.468 198.357 976.727L199.855 974.422C202.185 970.882 204.266 969.729 206.929 969.729C209.259 969.729 212.005 970.388 215.417 972.034L225.238 976.645C226.236 977.139 227.318 976.892 227.817 975.739L232.478 965.53C232.977 964.377 232.644 963.636 231.479 963.06ZM188.287 945.03C203.101 952.193 207.428 953.263 213.67 953.263C220.993 953.263 227.235 950.217 232.811 941.654L233.726 940.255C234.475 939.102 234.642 938.69 234.642 938.196C234.642 937.702 234.392 937.291 233.476 936.714L224.072 930.869C223.573 930.54 223.157 930.375 222.741 930.375C222.242 930.375 221.909 930.622 221.409 931.363L219.911 933.668C217.581 937.208 215.501 938.361 212.838 938.361C210.507 938.361 207.761 937.702 204.349 936.056L194.529 931.445C193.53 930.951 192.448 931.198 191.949 932.351L187.289 942.56C186.789 943.713 187.122 944.454 188.287 945.03Z" fill="white"/></g></g>'],
    vercel: ['#000000', '<g stroke="none" fill="none" transform="translate(0 1.5652173913) scale(0.208695652174)"><path fill="white" fill-rule="evenodd" d="M57.5 0 115 100H0z" clip-rule="evenodd" fill-opacity="1"/></g>'],
    sentry: ['#362D59', '<g stroke="none" fill="#fff" transform="translate(0 1.44006257741) scale(0.782217586859)"><path d="M17.6034 1.36866C17.3509 0.951093 16.9941 0.605636 16.5679 0.365826C16.1417 0.126017 15.6605 0 15.1711 0C14.6815 0 14.2003 0.126017 13.7741 0.365826C13.3479 0.605636 12.9913 0.951093 12.7386 1.36866L8.73718 8.19429C11.7941 9.71429 14.3986 12.0043 16.2921 14.8368C18.1856 17.6691 19.3023 20.9457 19.5311 24.3408H16.7216C16.4932 21.4306 15.5056 18.6301 13.8567 16.2167C12.2078 13.8032 9.95466 11.8604 7.32036 10.5806L3.61696 16.958C5.09792 17.6195 6.38807 18.6412 7.36884 19.9292C8.34973 21.2171 8.98963 22.7301 9.22982 24.3287H2.77777C2.70125 24.3234 2.62729 24.299 2.56253 24.2582C2.49779 24.2171 2.4443 24.1608 2.40689 24.0941C2.36948 24.0273 2.34933 23.9525 2.34826 23.8761C2.34718 23.7997 2.36523 23.7243 2.40074 23.6565L4.18858 20.6282C3.58286 20.1249 2.8906 19.735 2.14533 19.4775L0.375743 22.5058C0.191513 22.8205 0.0719262 23.1685 0.0238999 23.5296C-0.0241263 23.8908 0.000387371 24.2578 0.0960011 24.6094C0.191626 24.9611 0.356439 25.2903 0.580887 25.5779C0.805336 25.8655 1.08493 26.1059 1.40344 26.285C1.8231 26.5204 2.2961 26.6456 2.77777 26.6484H11.6136C11.7777 24.6316 11.416 22.6068 10.5637 20.7701C9.71143 18.9334 8.39732 17.347 6.74874 16.1646L8.15342 13.7421C10.234 15.1653 11.9061 17.1042 13.0044 19.3676C14.1029 21.6309 14.5898 24.1404 14.417 26.6484H21.9027C22.0771 22.8492 21.2472 19.0709 19.496 15.6912C17.7449 12.3115 15.1338 9.44863 11.9237 7.3888L14.7636 2.54362C14.8268 2.43803 14.9294 2.3616 15.049 2.33097C15.1686 2.30035 15.2955 2.31801 15.4021 2.3801C15.7244 2.55573 27.7406 23.4384 27.9656 23.6807C28.0053 23.7515 28.0254 23.8315 28.0241 23.9125C28.0227 23.9935 27.9999 24.0728 27.9579 24.1423C27.916 24.2117 27.8563 24.2689 27.7851 24.308C27.7138 24.3471 27.6335 24.3668 27.5521 24.3652H24.6575C24.694 25.1362 24.694 25.9054 24.6575 26.6726H27.5643C27.9334 26.6751 28.2992 26.6045 28.6408 26.4651C28.9823 26.3257 29.2927 26.1202 29.5541 25.8606C29.8154 25.6009 30.0223 25.2922 30.163 24.9524C30.3038 24.6124 30.3753 24.2482 30.3737 23.8806C30.3741 23.3951 30.2439 22.9182 29.9966 22.4997L17.6034 1.36866Z"/></g>'],
    stripe: ['#635BFF', '<g stroke="none" fill="none" transform="translate(-9.410649568 -9.410649568) scale(0.08363534987)"><path fill-rule="evenodd" clip-rule="evenodd" d="M120 392L392 334.317V120L120 178.357V392Z" fill="white"/></g>'],
    context7: ['#0E7C86', '<g stroke="none" fill="none" transform="translate(0 0) scale(0.857142857143)"><rect width="28" height="28" rx="4" fill="black" fill-opacity="1"/><path d="M10.5724 15.2565C10.5724 17.5025 9.6613 19.3778 8.17805 21.1047H11.6319L11.6319 22.7786H6.33459V21.1895C7.95557 19.3566 8.58065 17.8628 8.58065 15.2565L10.5724 15.2565Z" fill="white" fill-opacity="1"/><path d="M17.4276 15.2565C17.4276 17.5025 18.3387 19.3778 19.822 21.1047H16.3681V22.7786H21.6654V21.1895C20.0444 19.3566 19.4194 17.8628 19.4194 15.2565H17.4276Z" fill="white" fill-opacity="1"/><path d="M10.5724 12.7435C10.5724 10.4975 9.66131 8.62224 8.17807 6.89532L11.6319 6.89532V5.22137L6.33461 5.22137V6.81056C7.95558 8.64343 8.58066 10.1373 8.58066 12.7435L10.5724 12.7435Z" fill="white" fill-opacity="1"/><path d="M17.4276 12.7435C17.4276 10.4975 18.3387 8.62224 19.822 6.89532L16.3681 6.89532L16.3681 5.22138L21.6654 5.22138V6.81056C20.0444 8.64343 19.4194 10.1373 19.4194 12.7435H17.4276Z" fill="white" fill-opacity="1"/></g>'],
    filesystem: ['#2F7FD8', '<path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h4l2 2.5h7A2.5 2.5 0 0 1 21 10v7.5a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5Z"/>'],
  };
  const markFor = (...keys: Array<string | undefined>): string => {
    for (const key of keys) {
      const k = String(key || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
      if (!k) continue;
      const brand = BRAND[k];
      if (brand) return `<svg viewBox="0 0 24 24" fill="#fff" aria-hidden="true" data-mark="${k}" style="--ah-brand:#${brand[0]}"><path d="${brand[1]}"/></svg>`;
      const glyph = GLYPH[k];
      if (glyph) return `<svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" data-mark="${k}" style="--ah-brand:${glyph[0]}">${glyph[1]}</svg>`;
    }
    return '';
  };
  // Near-black brand colours (GitHub, Notion, Vercel) fall back to a neutral tile so the white mark stays visible on dark themes.
  const markColor = (mark: string): string => {
    const brand = /--ah-brand:([^"]+)"/.exec(mark)?.[1] || '';
    return /^#(?:0{6}|181717|172b4d)$/i.test(brand) ? '#4b5058' : brand;
  };
  window.appBrandMark = (...names) => { const svg = markFor(...names); return svg ? { svg, color: markColor(svg) } : null; };
  const tile = (name: string, accent?: string, size = '', id = '', icon = ''): string => {
    const mark = markFor(id, name);
    if (!mark && icon) return `<span class="ah-tile has-picture${size}" aria-hidden="true"><img src="${esc(icon)}" alt=""></span>`;
    if (mark) {
      const color = accent || markColor(mark); // the catalog's curated accent wins
      return `<span class="ah-tile has-mark${size}" style="--ah-accent:${esc(color)}" aria-hidden="true">${mark}</span>`;
    }
    const color = accent || `hsl(${hue(name)} 52% 52%)`;
    return `<span class="ah-tile${size}" style="--ah-accent:${esc(color)}" aria-hidden="true">${esc(initials(name))}</span>`;
  };
  const harnessChip = (id: string, extra = ''): string => `<span class="ah-chip" data-h="${esc(id.replace('-local', ''))}">${esc(HARNESS_LABEL[id] || id)}${extra}</span>`;

  window.initAppsHub = function initAppsHub({ vscode, modal, pins }): ClankerAppsHubApi {
    const body = modal.body as HTMLElement;
    body.classList.add('cs', 'ah');
    body.innerHTML = `
      <div class="ah-tools">
        <div class="pill-track ah-tabs" role="tablist" aria-label="Apps & MCP sections">
          ${TABS.map(([id, label]) => `<button class="format-pill" role="tab" type="button" data-tab="${id}" aria-selected="false">${label}<span class="ah-tab-count"></span></button>`).join('')}
        </div>
        <label class="cs-model-search ah-search">${ICON.search}<input type="search" placeholder="Search apps" aria-label="Search apps" autocomplete="off" spellcheck="false"></label>
      </div>
      <div class="ah-status" role="status" aria-live="polite"></div>
      <div class="ah-view"></div>`;
    const view = body.querySelector('.ah-view') as HTMLElement;
    const status = body.querySelector('.ah-status') as HTMLElement;
    const search = body.querySelector('.ah-search input') as HTMLInputElement;
    const tabs = [...body.querySelectorAll<HTMLButtonElement>('[data-tab]')];

    let hub: Hub | null = null;
    let tab = 'discover';
    let category = 'all';
    let detailId = '';
    let store: Hub | null = null;
    let storeQuery: string | null = null;
    let busy = '';
    let seq = 0;
    const pending = new Map<number, (result: Hub) => void>();
    const picked = new Map<string, Set<string>>();
    let statusTimer: ReturnType<typeof setTimeout> | undefined;

    const flash = (text: string, kind = '') => {
      status.textContent = text; status.dataset.kind = kind;
      clearTimeout(statusTimer);
      statusTimer = setTimeout(() => { status.textContent = ''; }, kind === 'error' ? 6000 : 3200);
    };
    const call = (action: string, payload: Hub = {}): Promise<Hub> => new Promise((resolve) => {
      const requestId = ++seq;
      pending.set(requestId, resolve);
      vscode.postMessage({ type: 'appsHub', action, requestId, ...payload });
    });
    const run = async (key: string, action: string, payload: Hub, done?: string) => {
      if (busy) return;
      busy = key; render();
      const result = await call(action, payload);
      busy = '';
      if (result.hub) hub = result.hub;
      if (result.error) flash(result.error, 'error');
      else if (done) flash(done);
      if (action === 'installPlugin' && !result.error) store = null;
      render();
    };

    const availableTargets = () => HARNESSES.filter(([id]) => id !== 'workspace' || hub?.hasWorkspace);
    const targetsFor = (id: string, connected: string[]) => {
      if (!picked.has(id)) picked.set(id, new Set(connected.length ? connected : ['claude', 'codex']));
      return picked.get(id) as Set<string>;
    };
    const targetPicker = (id: string, connected: string[] = []) => {
      const set = targetsFor(id, connected);
      return `<div class="ah-targets" role="group" aria-label="Add to">${availableTargets().map(([h, label]) => {
        const on = set.has(h);
        const already = connected.includes(h);
        return `<button type="button" class="ah-target" data-h="${h}" data-target="${h}" aria-pressed="${on}"${already ? ' data-already="1" title="Already connected"' : ''}><span class="ah-dot"></span>${esc(h === 'workspace' ? `${label}${hub?.workspaceName ? ` · ${hub.workspaceName}` : ''}` : label)}${already ? ICON.check : ''}</button>`;
      }).join('')}</div>`;
    };
    const matches = (text: string) => {
      const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
      const hay = text.toLowerCase();
      return words.every((w) => hay.includes(w));
    };
    /** An app's picture from the host, only for one without a brand mark of ours. */
    const picture = (id: string, name: string) => (pins && !markFor(id.slice(id.indexOf(':') + 1), name) ? pins.icon(id) : '');
    const pinButton = (id: string, name: string) => {
      if (!pins) return '';
      const on = pins.has(id);
      const label = on ? `Take ${name} off the composer` : `Show ${name} as a button in the composer`;
      return `<button type="button" class="cs-btn is-small is-quiet ah-icon-btn ah-pin" data-pin-app="${esc(id)}" aria-pressed="${on}" title="${esc(label)}" aria-label="${esc(label)}">${ICON.pin}</button>`;
    };
    const empty = (title: string, text: string) => `<div class="ah-empty"><strong>${esc(title)}</strong><span>${esc(text)}</span></div>`;

    function renderDiscover(): string {
      const connectors = (hub?.connectors || []).filter((c) => (category === 'all' || c.category === category) && matches(`${c.name} ${c.description} ${c.badge}`));
      const cats = (hub?.categories || []).map((c) => `<button type="button" class="ah-cat" data-cat="${esc(c.id)}" aria-pressed="${c.id === category}">${esc(c.label)}</button>`).join('');
      const cards = connectors.map((c) => `
        <button type="button" class="ah-card" data-open="${esc(c.id)}">
          ${tile(c.name, c.accent, '', c.id, picture(`mcp:${c.id}`, c.name))}
          <span class="ah-card-text"><span class="ah-card-name">${esc(c.name)}${c.connected ? `<span class="ah-on">${ICON.check}Connected</span>` : ''}</span><span class="ah-card-desc">${esc(c.description)}</span></span>
        </button>`).join('');
      return `<div class="ah-cats" role="group" aria-label="Category">${cats}</div>
        <div class="ah-grid">${cards || empty('No apps match', 'Try another word, or add any server under Custom.')}</div>`;
    }

    function renderDetail(): string {
      const c = (hub?.connectors || []).find((x) => x.id === detailId);
      if (!c) { detailId = ''; return renderDiscover(); }
      const connected: string[] = c.connectedProviders || [];
      const set = targetsFor(c.id, connected);
      const fresh = [...set].filter((h) => !connected.includes(h));
      const how = c.transport === 'stdio'
        ? `Runs locally with <code>${esc([c.command, ...(c.args || [])].join(' '))}</code>`
        : `Hosted by ${esc(c.badge === 'Official' ? c.name : c.badge)} at <code>${esc(c.url)}</code>`;
      const auth = c.auth === 'oauth'
        ? (c.transport === 'stdio' ? 'Asks for your account the first time it starts.' : 'You sign in with your account in the browser the first time an agent uses it. No keys to paste.')
        : 'No sign-in needed.';
      const pages = hub?.harnessConnectorPages || {};
      const cloud = c.cloudFirst ? `<div class="ah-note"><strong>Easiest:</strong> ${esc(c.cloudNote)}
          <span class="ah-note-links">${Object.values(pages).map((p: any) => `<button type="button" class="cs-btn is-small is-quiet" data-url="${esc(p.url)}">${ICON.link}<span>${esc(p.label)}</span></button>`).join('')}</span></div>` : '';
      return `<div class="ah-detail">
        <button type="button" class="cs-btn is-small is-quiet ah-back" data-back>${ICON.back}<span>All apps</span></button>
        <div class="ah-hero">${tile(c.name, c.accent, ' is-large', c.id, picture(`mcp:${c.id}`, c.name))}<div><h3>${esc(c.name)}</h3><p>${esc(c.description)}</p><span class="ah-badge">${esc(c.badge)}</span></div></div>
        ${cloud}
        <section class="ah-section"><h4>Use it in</h4>${targetPicker(c.id, connected)}</section>
        <section class="ah-section ah-facts"><div>${ICON.key}<span>${auth}</span></div><div>${svg('<rect x="2.5" y="3.5" width="11" height="9" rx="1.5"/><path d="m5 7 2 1.5L5 10M8.5 10.5h2.5"/>')}<span>${how}</span></div></section>
        <div class="ah-actions">
          <button type="button" class="cs-btn is-primary" data-connect="${esc(c.id)}"${!fresh.length || busy ? ' disabled' : ''}>${busy === `connect:${c.id}` ? 'Connecting…' : fresh.length ? `Connect to ${fresh.length === 1 ? HARNESS_LABEL[fresh[0]] : `${fresh.length} apps`}` : connected.length ? 'Connected' : 'Pick an app above'}</button>
          ${c.docsUrl ? `<button type="button" class="cs-btn is-quiet" data-url="${esc(c.docsUrl)}">${ICON.link}<span>Docs</span></button>` : ''}
        </div>
      </div>`;
    }

    function renderInstalled(): string {
      const mcps = (hub?.mcps || []).filter((m) => matches(`${m.displayName} ${m.name} ${m.summary}`));
      const plugins = (hub?.plugins || []).filter((p) => matches(`${p.displayName} ${p.id} ${p.description} ${p.provider}`));
      const mcpRows = mcps.map((m) => `
        <li class="ah-row">
          ${tile(m.displayName, undefined, '', m.name, picture(`mcp:${m.id}`, m.displayName))}
          <div class="ah-row-text"><span class="ah-row-name">${esc(m.displayName)}<span class="ah-kind">${esc(m.transport === 'stdio' ? 'Local' : 'Remote')}</span></span><span class="ah-row-sub">${esc(m.summary)}</span>
            <span class="ah-row-chips">${m.instances.map((i) => harnessChip(i.target, `<button type="button" class="ah-chip-x" data-remove="${esc(m.name)}" data-target="${esc(i.target)}" aria-label="Remove ${esc(m.displayName)} from ${esc(HARNESS_LABEL[i.target] || i.target)}" title="Remove from ${esc(HARNESS_LABEL[i.target] || i.target)}">${ICON.close}</button>`)).join('')}</span></div>
          <div class="ah-row-actions">
            ${m.instances.some((i) => i.enabled) ? pinButton(`mcp:${m.id}`, m.displayName) : ''}
            ${m.supportsOAuth && m.instances.some((i) => i.target === 'codex') ? `<button type="button" class="cs-btn is-small is-quiet" data-signin="${esc(m.name)}" data-provider="codex" title="Sign in for Codex">${ICON.key}<span>Sign in</span></button>` : ''}
            <button type="button" class="cs-btn is-small is-quiet ah-icon-btn" data-config="${esc(m.instances[0]?.file || '')}" title="Open config file" aria-label="Open config file for ${esc(m.displayName)}">${ICON.file}</button>
          </div>
        </li>`).join('');
      const pluginRows = plugins.map((p) => `
        <li class="ah-row">
          ${tile(p.displayName, undefined, '', '', picture(`plugin:${p.name.toLowerCase()}`, p.displayName))}
          <div class="ah-row-text"><span class="ah-row-name">${esc(p.displayName)}${p.version ? `<span class="ah-kind">${esc(p.version)}</span>` : ''}</span><span class="ah-row-sub">${esc(p.description || p.sourceLabel || p.id)}</span>
            <span class="ah-row-chips">${harnessChip(p.provider)}${p.sourceLabel ? `<span class="ah-chip is-plain">${esc(p.sourceLabel)}</span>` : ''}</span></div>
          <div class="ah-row-actions">${p.enabled ? pinButton(`plugin:${p.name.toLowerCase()}`, p.displayName) : ''}${p.toggleable
            ? `<button class="cs-switch" type="button" role="switch" aria-checked="${p.enabled}" aria-label="${esc(p.displayName)} enabled" data-toggle="${esc(p.id)}" data-provider="${esc(p.provider)}"${busy ? ' disabled' : ''}></button>`
            : `<span class="ah-kind" title="Managed by ${esc(HARNESS_LABEL[p.provider] || p.provider)}">Managed</span>`}</div>
        </li>`).join('');
      return `<section class="ah-section"><h4>MCP servers <span>${mcps.length}</span></h4>${mcpRows ? `<ul class="ah-list">${mcpRows}</ul>` : empty('No servers yet', 'Connect one from Discover — it appears here with every app that uses it.')}</section>
        <section class="ah-section"><h4>Plugins <span>${plugins.length}</span></h4>${pluginRows ? `<ul class="ah-list">${pluginRows}</ul>` : empty('No plugins', 'Browse the Plugin store to add one to Claude.')}</section>`;
    }

    function renderStore(): string {
      const q = search.value.trim();
      if (storeQuery !== q) {
        storeQuery = q;
        void call('search', { query: q }).then((result) => { if (storeQuery === q) { store = result.search || { items: [] }; if (tab === 'plugins') render(); } });
      }
      if (!store) return `<div class="ah-empty"><span>Loading Claude's plugin marketplaces…</span></div>`;
      const rows = (store.items || []).map((p) => `
        <li class="ah-row">
          ${tile(p.displayName)}
          <div class="ah-row-text"><span class="ah-row-name">${esc(p.displayName)}${p.isExternalMcp ? '<span class="ah-kind">MCP</span>' : ''}</span><span class="ah-row-sub">${esc(p.description || p.id)}</span>
            <span class="ah-row-chips"><span class="ah-chip is-plain">${esc(p.marketplaceLabel)}</span>${p.author ? `<span class="ah-chip is-plain">${esc(p.author)}</span>` : ''}</span></div>
          <div class="ah-row-actions">${p.installed
            ? `<span class="ah-on">${ICON.check}${p.enabled ? 'Installed' : 'Off'}</span>`
            : `<button type="button" class="cs-btn is-small" data-install="${esc(p.id)}"${busy ? ' disabled' : ''}>${busy === `install:${p.id}` ? 'Installing…' : `${ICON.plus}<span>Install</span>`}</button>`}</div>
        </li>`).join('');
      return `<p class="ah-lede">Plugins from the Claude Code marketplaces on this computer (${store.catalogTotal || 0}). Installing runs <code>claude plugin install</code>.</p>
        ${rows ? `<ul class="ah-list">${rows}</ul>` : empty(store.catalogTotal ? 'Nothing matches' : 'No marketplace yet', store.catalogTotal ? 'Try another word.' : 'Run /plugin in Claude Code once to add the official marketplace.')}`;
    }

    function renderCustom(): string {
      return `<form class="ah-form" autocomplete="off">
        <p class="ah-lede">Any MCP server: paste its URL, or the command from its README.</p>
        <label class="ah-field"><span>Name</span><input name="name" required pattern="[a-zA-Z0-9][a-zA-Z0-9._\\-]{0,63}" placeholder="postgres" spellcheck="false"></label>
        <div class="ah-field"><span>Kind</span><div class="pill-track ah-kinds" role="radiogroup" aria-label="Server kind">
          <button class="format-pill" type="button" role="radio" data-kind="http" aria-checked="true">Remote URL</button>
          <button class="format-pill" type="button" role="radio" data-kind="stdio" aria-checked="false">Local command</button></div></div>
        <label class="ah-field" data-for="http"><span>URL</span><input name="url" type="url" placeholder="https://mcp.example.com/mcp" spellcheck="false"></label>
        <label class="ah-field" data-for="stdio" hidden><span>Command</span><input name="command" placeholder="npx -y @modelcontextprotocol/server-postgres postgres://localhost/db" spellcheck="false"></label>
        <div class="ah-field"><span>Use it in</span>${targetPicker('__custom')}</div>
        <div class="ah-actions"><button type="submit" class="cs-btn is-primary"${busy ? ' disabled' : ''}>${busy === 'custom' ? 'Adding…' : 'Add server'}</button></div>
      </form>`;
    }

    function render() {
      tabs.forEach((b) => {
        b.setAttribute('aria-selected', String(b.dataset.tab === tab));
        const count = b.querySelector('.ah-tab-count') as HTMLElement;
        count.textContent = b.dataset.tab === 'installed' && hub ? ` ${hub.mcps.length + hub.plugins.length}` : '';
      });
      search.closest('label')!.hidden = tab === 'custom' || Boolean(detailId && tab === 'discover');
      search.placeholder = tab === 'plugins' ? 'Search plugins' : tab === 'installed' ? 'Filter connected' : 'Search apps';
      const connectedCount = (hub?.connectors || []).filter((c) => c.connected).length;
      (modal.count as HTMLElement).textContent = hub ? `${connectedCount} of ${hub.connectors.length} apps connected` : '';
      const form = view.querySelector<HTMLFormElement>('.ah-form');
      const saved = form ? Object.fromEntries(new FormData(form)) : null;
      const savedKind = form?.querySelector('[data-kind][aria-checked="true"]')?.getAttribute('data-kind');
      if (!hub) { view.innerHTML = `<div class="ah-empty"><span>Reading your apps…</span></div>`; return; }
      view.innerHTML = tab === 'discover' ? (detailId ? renderDetail() : renderDiscover())
        : tab === 'installed' ? renderInstalled()
        : tab === 'plugins' ? renderStore()
        : renderCustom();
      const next = view.querySelector<HTMLFormElement>('.ah-form');
      if (next && saved) {
        for (const [k, v] of Object.entries(saved)) { const input = next.elements.namedItem(k) as HTMLInputElement | null; if (input) input.value = String(v); }
        if (savedKind) setKind(next, savedKind);
      }
    }
    function setKind(form: HTMLElement, kind: string) {
      form.querySelectorAll('[data-kind]').forEach((b) => b.setAttribute('aria-checked', String(b.getAttribute('data-kind') === kind)));
      form.querySelectorAll<HTMLElement>('[data-for]').forEach((el) => { el.hidden = el.dataset.for !== kind; });
    }

    body.addEventListener('click', (event) => {
      const el = (event.target as HTMLElement).closest<HTMLButtonElement>('button');
      if (!el || el.disabled) return;
      const d = el.dataset;
      if (d.tab) { tab = d.tab; detailId = ''; search.value = ''; storeQuery = null; render(); return; }
      if (d.cat) { category = d.cat; render(); return; }
      if (d.open) { detailId = d.open; render(); (view.querySelector('.ah-back') as HTMLElement)?.focus(); view.scrollTop = 0; return; }
      if (d.back !== undefined) { const id = detailId; detailId = ''; render(); view.querySelector<HTMLElement>(`[data-open="${CSS.escape(id)}"]`)?.focus(); return; }
      if (d.pinApp) { const id = d.pinApp; pins?.set(id, !pins.has(id)); render(); view.querySelector<HTMLElement>(`[data-pin-app="${CSS.escape(id)}"]`)?.focus(); return; }
      if (d.kind) { setKind(el.closest('.ah-form') as HTMLElement, d.kind); return; }
      if (d.target && el.classList.contains('ah-target')) {
        const id = tab === 'custom' ? '__custom' : detailId;
        const set = targetsFor(id, []);
        if (el.dataset.already) return;
        if (set.has(d.target)) set.delete(d.target); else set.add(d.target);
        if (tab === 'custom') el.setAttribute('aria-pressed', String(set.has(d.target)));
        else render();
        return;
      }
      if (d.connect) {
        const c = hub?.connectors.find((x) => x.id === d.connect);
        const targets = [...targetsFor(d.connect, c?.connectedProviders || [])].filter((h) => !(c?.connectedProviders || []).includes(h));
        void run(`connect:${d.connect}`, 'connect', { id: d.connect, targets }, `${c?.name || 'App'} is ready in ${targets.map((h) => HARNESS_LABEL[h]).join(', ')}. New chats pick it up.`);
        return;
      }
      if (d.remove) { void run(`remove:${d.remove}`, 'remove', { name: d.remove, target: d.target }, `Removed from ${HARNESS_LABEL[d.target as string] || d.target}.`); return; }
      if (d.toggle) { void run(`toggle:${d.toggle}`, 'togglePlugin', { id: d.toggle, provider: d.provider, enabled: el.getAttribute('aria-checked') !== 'true' }); return; }
      if (d.install) { void run(`install:${d.install}`, 'installPlugin', { id: d.install }, 'Installed. New Claude chats load it.'); return; }
      if (d.signin) { void call('signIn', { name: d.signin, provider: d.provider }).then((r) => r.error && flash(r.error, 'error')); return; }
      if (d.config) { void call('openConfig', { file: d.config }).then((r) => r.error && flash(r.error, 'error')); return; }
      if (d.url) { void call('openUrl', { url: d.url }).then((r) => r.error && flash(r.error, 'error')); return; }
    });
    body.addEventListener('submit', (event) => {
      event.preventDefault();
      const form = event.target as HTMLFormElement;
      const data = Object.fromEntries(new FormData(form)) as Record<string, string>;
      const transport = form.querySelector('[data-kind][aria-checked="true"]')?.getAttribute('data-kind') || 'http';
      void run('custom', 'addCustom', { ...data, transport, targets: [...targetsFor('__custom', [])] }, `Added ${data.name}.`).then(() => {
        if (status.dataset.kind !== 'error') { form.reset(); tab = 'installed'; render(); }
      });
    });
    search.addEventListener('input', () => { if (tab !== 'plugins') render(); else { clearTimeout(searchTimer); searchTimer = setTimeout(render, 180); } });
    let searchTimer: ReturnType<typeof setTimeout> | undefined;

    return {
      refresh() { if (hub) render(); },
      show(nextTab?: string) {
        if (nextTab && TABS.some(([id]) => id === nextTab)) { tab = nextTab; detailId = ''; }
        render();
        void call('load').then((result) => { if (result.hub) hub = result.hub; if (result.error) flash(result.error, 'error'); render(); });
        (tab === 'custom' ? view.querySelector<HTMLElement>('input[name="name"]') : search)?.focus({ preventScroll: true });
      },
      handle(message) {
        if (message?.type !== 'appsHubResult') return false;
        const resolve = pending.get(message.requestId);
        if (resolve) { pending.delete(message.requestId); resolve(message); }
        return true;
      },
    };
  };
})();
