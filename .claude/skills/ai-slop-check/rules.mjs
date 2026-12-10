// The 20 "AI slop" design tells, as heuristics over source code, copy (message JSON) and theme tokens.
// A hit is a lead for a human or agent to judge, not proof: each rule says what to look at.
//
// severity "hard": should not appear at all without an allowlist entry and a reason.
// severity "soft": fine in moderation; the problem is several of them on the same surface.
//
// kind "code":  regex per line of .ts/.tsx/.css source.
// kind "copy":  regex per string value of a JSON copy file, with the locale ("en" or "uk") passed in.
// kind "file":  function over a whole source file, returns hit lines.
// kind "token": function over a CSS custom property name and value.

const word = (stems) => new RegExp(`(?<![\\p{L}-])(${stems})(?![\\p{L}])`, "iu");

export const rules = [
  {
    id: "arrows",
    n: 1,
    title: "Arrows on every button",
    severity: "soft",
    hint: "An arrow on one primary CTA is fine; on every button and link it is a tell.",
    code: /&rarr;|<ArrowRight|ArrowRightIcon|arrow-right|(<button|<Button|<Link|<a\s|[cC]ta\b).*[→➜➔⟶]/,
    // A trailing or leading arrow is a button label; one in the middle is a path ("Catalog → Categories") or a change log.
    copy: () => /^\s*[→➜➔⟶]|[→➜➔⟶]\s*$/,
  },
  {
    id: "dots",
    n: 2,
    title: "Little dots between words",
    severity: "soft",
    hint: 'Middle dots as separators ("Fast · Simple · Secure").',
    // One separator is a title or a meta line ("{page} · Admin"); two or more make a slogan list.
    code: /&middot;|&bull;|(\s[·•]\s.*){2,}/,
    copy: () => /(\s[·•](\s.*)?){2,}/,
    skipKey: /title|app\.name/i,
  },
  {
    id: "eyebrows",
    n: 3,
    title: "Overusing eyebrows",
    severity: "soft",
    hint: "Small uppercase tracked label above a heading. One per page is a choice; one per section is a tell.",
    code: /\buppercase\b.*\btracking-|\btracking-.*\buppercase\b|text-transform:\s*uppercase/,
    copyKey: /(eyebrow|kicker|overline|tagline)/i,
  },
  {
    id: "cream",
    n: 4,
    title: "Cream backgrounds",
    severity: "soft",
    hint: "Warm off-white page background. Fine for a brand that asked for it; a default for none.",
    token: (name, value) => /background|surface|canvas/.test(name) && isCream(value),
  },
  {
    id: "italic-word",
    n: 5,
    title: "One italic word in the headline",
    severity: "soft",
    hint: "An <em> or italic span inside a heading, usually a serif.",
    code: /<em[\s>]|<i[\s>]|(?<!not-)\bitalic\b|font-style:\s*italic/,
    copy: () => /<em>|<i>|(^|\s)\*[^*\s][^*]*\*(\s|$)/,
  },
  {
    id: "sparkles",
    n: 6,
    title: "Sparkle icons",
    severity: "hard",
    hint: "✨ and sparkle glyphs read as 'made by AI'.",
    code: /sparkle|✨|✦|✧|❇/i,
    copy: () => /✨|✦|✧|❇/,
  },
  {
    id: "cards-everywhere",
    n: 7,
    title: "Everything in a card",
    severity: "soft",
    hint: "Four or more card containers in one file. Check the page: does every block sit in a bordered box?",
    file: (lines) => {
      const card =
        /<Card\b|\brounded-(card|lg|xl|2xl|3xl)\b.*\bborder\b|\bborder\b.*\brounded-(card|lg|xl|2xl|3xl)\b/;
      const hits = lines.flatMap((text, index) => (card.test(text) ? [index] : []));
      return hits.length >= 4 ? hits : [];
    },
  },
  {
    id: "quiet",
    n: 8,
    title: 'The word "quiet"',
    severity: "hard",
    hint: '"quiet confidence", "quietly powerful". Say the concrete thing instead.',
    copy: (locale) =>
      locale === "uk" ? word("тих(ий|а|е|о|і)|тихенько|спокійн\\p{L}*") : word("quiet\\p{L}*"),
  },
  {
    id: "numbered-sections",
    n: 9,
    title: "Numbered sections",
    severity: "soft",
    hint: '"01 / 02 / 03" labels on marketing sections. Real steps (checkout) are fine.',
    code: /(index|idx|step|i)\s*\+\s*1\s*\)?\s*\.padStart\(\s*2/,
    copy: () => /^0[1-9](\b|\s|\.|\/)|\b0[1-9]\s?\/\s?0[1-9]\b/,
  },
  {
    id: "pulsing-dots",
    n: 10,
    title: "Pulsing green dots",
    severity: "hard",
    hint: "Animated 'live' status dot. Skeleton loaders that pulse are a different thing: allowlist them.",
    code: /\banimate-(pulse|ping)\b.*\brounded-full\b|\brounded-full\b.*\banimate-(pulse|ping)\b|@keyframes\s+[\w-]*(pulse|ping)/,
  },
  {
    id: "glows",
    n: 11,
    title: "Blurry glows behind the hero",
    severity: "hard",
    hint: "Big blurred gradient blobs. backdrop-blur on overlays is not this.",
    code: /(?<!backdrop-)\bblur-(xl|2xl|3xl)\b|(?<!backdrop-)filter:\s*blur\(|radial-gradient\(/,
  },
  {
    id: "instrument-serif",
    n: 12,
    title: "Instrument Serif",
    severity: "hard",
    hint: "The default 'tasteful' AI serif.",
    code: /instrument[\s_-]?serif/i,
  },
  {
    id: "left-borders",
    n: 13,
    title: "Colored left borders",
    severity: "soft",
    hint: "Callouts and cards with an accent stripe on the left.",
    code: /\bborder-[ls]-(\d|\[)|border-left(-width|-color)?:|border-inline-start(-width|-color)?:/,
  },
  {
    id: "three-cards",
    n: 14,
    title: "Three icon cards in a row",
    severity: "soft",
    hint: "A 3-column grid of icon + title + text. Product grids are not this; feature blocks are.",
    file: (lines) => {
      const hasIcons = lines.filter((text) => /<\w+Icon\b/.test(text)).length >= 3;
      if (!hasIcons) return [];
      return lines.flatMap((text, index) =>
        /\bgrid-cols-3\b|repeat\(\s*3\s*,/.test(text) ? [index] : [],
      );
    },
  },
  {
    id: "pills",
    n: 15,
    title: "Pills above the headline",
    severity: "soft",
    hint: "A rounded-full badge ('New: v2 is here') right above the H1.",
    code: /\brounded-full\b.*\btext-(xs|sm)\b.*\bpx-|\bpx-.*\btext-(xs|sm)\b.*\brounded-full\b/,
    pathFilter: /hero|home|landing|banner/i,
    copyKey: /(^|\.)pill|hero\w*\.(badge|tag|sticker|pill|label)$/i,
  },
  {
    id: "real",
    n: 16,
    title: 'The word "real"',
    severity: "soft",
    hint: '"real results", "built for real teams".',
    // Only the marketing use: "real" as praise for people or outcomes. "Enter a real date" is plain copy.
    copy: (locale) =>
      locale === "uk"
        ? /справжн\p{L}*\s+(люд|команд|результат|клієнт|цінн|бізнес|майстр)/iu
        : /\breal\s+(people|teams?|results?|impact|world|difference|makers|craft)\b/i,
  },
  {
    id: "made-up-stats",
    n: 17,
    title: "Made up stats",
    severity: "hard",
    hint: '"10k+ customers", "99.9% uptime", "4.9/5". Only numbers the shop can back up.',
    copy: () =>
      /\d[\d\s,.]*\s?(k|K|тис\.?|млн)?\+\s+\p{L}|\b9\d[.,]\d+\s?%|\d[.,]\d\s?(★|\/\s?5)|\d+\s?(k|K)\b/u,
  },
  {
    id: "two-word-sentences",
    n: 18,
    title: "Two word sentences",
    severity: "soft",
    hint: '"Fast. Simple. Done." Three or more clipped sentences in a row.',
    copy: () => ({ test: hasClippedRun }),
  },
  {
    id: "fade-on-scroll",
    n: 19,
    title: "Sections fading on a scroll",
    severity: "hard",
    hint: "Reveal-on-scroll animations.",
    code: /IntersectionObserver|whileInView|useInView|data-aos|animate-fade|fade-?in|animation-timeline:\s*view/i,
  },
  {
    id: "dithering",
    n: 20,
    title: "Dithering",
    severity: "hard",
    hint: "Pixel-dot dithered images or gradients.",
    code: /dither|bayer|image-rendering:\s*pixelated/i,
  },
];

function hasClippedRun(text) {
  const sentences = text.split(/(?<=[.!?])\s+/).filter(Boolean);
  let run = 0;
  for (const sentence of sentences) {
    // Screen-reader announcements with placeholders ("Items: {count}.") are not slogans.
    const isClipped =
      /[.!?]$/.test(sentence) && !sentence.includes("{") && sentence.split(/\s+/).length <= 2;
    run = isClipped ? run + 1 : 0;
    if (run >= 3) {
      return true;
    }
  }
  return false;
}

function isCream(value) {
  const hex = value.trim().match(/^#([0-9a-f]{6}|[0-9a-f]{3})$/i);
  if (hex) {
    const full = hex[1].length === 3 ? [...hex[1]].map((c) => c + c).join("") : hex[1];
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
    return Math.min(r, g, b) >= 0xd8 && r - b >= 10 && r >= g && g >= b;
  }
  const oklch = value.match(/oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([\d.]+)/i);
  if (oklch) {
    const lightness = Number(oklch[1]) / (oklch[2] ? 100 : 1);
    const [chroma, hue] = [Number(oklch[3]), Number(oklch[4])];
    return lightness > 0.9 && chroma > 0.005 && chroma < 0.08 && hue >= 40 && hue <= 110;
  }
  return false;
}
