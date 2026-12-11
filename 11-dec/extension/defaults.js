// The plugin's settings and their defaults (shared by the page script and the popup).
globalThis.ANTS_DEFAULTS = {
  mode: 'follow',        // 'follow' the cursor | 'auto' (the ant eats by itself)
  takeClicks: 1,         // clicks to take a word or an image: 1 | 2 | 0 (hold the ant still on it for a second)
  dropClicks: 1,         // clicks to put a piece down: 1 | 2
  links: 'leave',        // 'leave' links alone (their words cannot be taken) | 'take' (their words can be taken)
  takeWords: true,
  takeImages: true,
  blocks: true,          // pieces put down are solid: ants push them
  ghosts: true,          // show the other ants on the page
  share: true,           // share with the nest (off: private, nothing leaves this browser, nobody else is seen)
  corner: 'br',          // where the hole is: br | bl | tr | tl
  speed: 'normal',       // slow | normal | fast
  appetite: 'normal',    // calm | normal | busy (how soon the ant goes on to the next piece in automatic mode)
  steer: true,           // in automatic mode, moving the mouse takes over for a moment
  offSites: []           // hostnames where the ants stay away
};
