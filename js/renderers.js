// ══════════════════════════════════════════
// RENDERING HELPERS
// ══════════════════════════════════════════

// Fallback act multiplier when multiplayer-scaling.json hasn't loaded or has no entry
const DEFAULT_ACT_MULTIPLIER = 1.1;

// Return the act multiplier for the currently open panel (from multiplayer-scaling.json;
// act 3 bosses use the special '3_boss' key defined there)
function getActMultiplier() {
  if (!openPanelInfo || !multiplayerScaling.actMultipliers) return DEFAULT_ACT_MULTIPLIER;
  const actNum = zoneToActNumber[openPanelInfo.act] || '1';
  const key = (actNum === '3' && openPanelInfo.cat === 'boss') ? '3_boss' : actNum;
  return multiplayerScaling.actMultipliers[key] || DEFAULT_ACT_MULTIPLIER;
}

// Scale a number by playerCount × actMultiplier, rounding down
function scaleNum(n) {
  if (playerCount <= 1) return n;
  return Math.floor(n * playerCount * getActMultiplier());
}

// Per-power multiplayer scaling formulas, keyed by the formula name in
// multiplayer-scaling.json's powerFormulas. These mirror each power's
// GetScaledAmountForMultiplayer in the game source. Unlike HP/block, these
// power amounts do NOT get the act multiplier — only the player-count formula.
const POWER_SCALE_FORMULAS = {
  additive: (n, p) => n + (p - 1),                // Artifact
  linear: (n, p) => n * p,                        // Slippery
  half_linear: (n, p) => n * (1 + (p - 1) * 0.5), // Skittish
  counter: (n, p) => n * ((p - 1) * 2 + 1),       // Plating, Buffer
};

// Block gained by enemies (MultiplayerScalingModel.ModifyBlockMultiplicative):
// ×playerCount at 1–2 players, ×playerCount×actMultiplier at 3+. This differs
// from HP (scaleNum), which applies the act multiplier at 2 players too. Needs
// the act multiplier, so it can't be a pure count formula in the table above.
function scaleBlock(n) {
  if (playerCount <= 1) return n;
  if (playerCount <= 2) return Math.floor(n * playerCount);
  return Math.floor(n * playerCount * getActMultiplier());
}

// Replace all numbers in an HP string with scaled values
function scaleHP(text) {
  if (playerCount <= 1) return text;
  return text.replace(/\d+/g, match => scaleNum(parseInt(match, 10)));
}

// HP scaling for monsters that revive with playerCount only (no act multiplier) — e.g. Test Subject stages 2+3
function scaleHPPlayerCountOnly(text) {
  if (playerCount <= 1) return text;
  return text.replace(/\d+/g, match => Math.floor(parseInt(match, 10) * playerCount));
}

// Scale {power_key} N values for scalable powers. Each power uses the formula
// named for it in multiplayer-scaling.json (POWER_SCALE_FORMULAS, or the special
// block_multiplicative rule). A scalable power with no named formula falls back
// to the game's default (amount × players × act multiplier, same as HP/scaleNum).
function scaleEffects(text) {
  if (playerCount <= 1) return text;
  const scalableKeys = Object.keys(powersRef).filter(k => powersRef[k].scalesInMultiplayer);
  if (scalableKeys.length === 0) return text;
  const keyPattern = scalableKeys.map(k => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const re = new RegExp(`(\\{(${keyPattern})(?:\\|icon)?\\})\\s*(\\d+(?:\\s*\\(\\d+\\))?)`, 'g');
  return text.replace(re, (match, tag, key, nums) => {
    const scaleFn = powerScaleFn(key);
    const scaled = nums.replace(/\d+/g, n => scaleFn(parseInt(n, 10)));
    return `${tag} ${scaled}`;
  });
}

// How the game scales an amount of power `key` given to an enemy in multiplayer (PowerCmd.Apply calls the power's
// GetScaledAmountForMultiplayer when it scales), or null for a power that doesn't scale / one player
function powerScaleFn(key) {
  if (playerCount <= 1 || !powersRef[key]?.scalesInMultiplayer) return null;
  const formulaName = (multiplayerScaling.powerFormulas || {})[key];
  if (formulaName === 'block_multiplicative') return scaleBlock;
  if (POWER_SCALE_FORMULAS[formulaName]) return n => Math.floor(POWER_SCALE_FORMULAS[formulaName](n, playerCount));
  return scaleNum;
}

function scalePowerAmount(key, n) {
  const fn = powerScaleFn(key);
  return fn ? fn(Number(n)) : n;
}

// ══════════════════════════════════════════
// ASCENSION & DREAD MODE
// ══════════════════════════════════════════
// Each "base (ascension)" pair collapses to one value once the ascension is
// known: from ?asc= (ascensionLevel), or Dread, which runs with every
// Ascension modifier on. Dread* CSV columns override a field outright (boss
// buffs that only exist in Dread) and are highlighted.
// Both transforms run on raw cell text, before multiplayer scaling and HTML.

// Enemies get tougher at two Ascension levels: Tough Enemies raises HP, and
// Deadly Enemies raises everything else, apart from the few values written
// "N (A8 M)", which the game raises at Tough Enemies too.
const TOUGH_ENEMIES = 8;
const DEADLY_ENEMIES = 9;

// "N (M)" pairs as written in the CSVs: 8 (10), 10x2 (11x2), 10xN (11xN), 70 - 78 (76 - 86), 5 (A8 9).
// The ascension half must start with a digit, so "(N = ...)" style asides are left alone.
const ASC_PAIR_RE = /(\d+(?:x(?:\d+|N))?(?:\s*-\s*\d+)?)\s*\((A8 )?(\d+(?:x(?:\d+|N))?(?:\s*-\s*\d+)?)\)/g;

// The ascension the values are for: every modifier in Dread, else ?asc=, else
// null (unknown: both values of each pair are shown)
function effectiveAscension() {
  return dreadMode ? Infinity : ascensionLevel;
}

// `hp`: the text is an HP value, which Tough Enemies raises
function ascensionText(text, hp) {
  if (!text) return text;
  const level = effectiveAscension();
  return text.replace(ASC_PAIR_RE, (pair, base, a8, asc) => {
    if (level === null) return a8 ? pair.replace('(A8 ', '(') : pair;
    return level >= (hp || a8 ? TOUGH_ENEMIES : DEADLY_ENEMIES) ? asc : base;
  });
}

// Text to show for a field with an optional Dread override.
// Returns { text, dread, base } — dread is true when the override is in effect; base is the field's own text at
// the ascension in effect (every modifier, in Dread), what the override changes.
function dreadText(base, override, hp) {
  const own = ascensionText(base, hp);
  if (dreadMode && override) return { text: override, dread: true, base: own };
  return { text: own, dread: false, base: own };
}

function markDread(html, isDread) {
  return isDread ? `<span class="dread-value">${html}</span>` : html;
}

// A Dread override highlighted part by part (a move's ;-clauses, a pattern's lines): only the parts that aren't in
// the field's own text get the Dread color (a changed number, an added clause), so what Dread keeps reads plain.
// render(part) is one part's HTML; the parts are joined with <br>.
function markDreadParts(fx, sep, render) {
  const left = (fx.base || '').split(sep).map(s => s.trim());
  return fx.text.split(sep).map(part => {
    const i = left.indexOf(part.trim());
    if (i < 0) return markDread(render(part), true);
    left.splice(i, 1);
    return render(part);
  }).join('<br>');
}

function moveEffectsText(move) {
  return dreadText(move.effects, move.dreadEffects);
}

function isMoveVisible(move) {
  if (move.mode === 'dread') return dreadMode;
  if (move.mode === 'no-dread') return !dreadMode;
  return true;
}

// Enemy list / multi badge for an encounter, honouring Dread compositions (e.g. a 3rd Kin Follower)
function encounterEnemies(enc) {
  return (dreadMode && enc.dreadEnemies && enc.dreadEnemies.length) ? enc.dreadEnemies : enc.enemies;
}

function encounterMulti(enc) {
  return (dreadMode && enc.dreadMulti) ? enc.dreadMulti : enc.multi;
}

function encountersWithEnemy(enemyKey) {
  const found = [];
  for (const zone in encounters) {
    for (const cat in encounters[zone]) {
      for (const enc of encounters[zone][cat]) {
        if (encounterEnemies(enc).includes(enemyKey)) found.push(enc);
      }
    }
  }
  return found;
}

// An encounter by its Key, in whatever zone and category it is, or null
function encounterByKey(key) {
  const at = slugToEncounter[key];
  return at ? (encounters[at.act][at.cat] || []).find(e => e.key === key) || null : null;
}

// The fights an event leads to (events.csv Fights: encounters of Category "event")
function eventFights(ev) {
  return (ev.fights || []).map(encounterByKey).filter(Boolean);
}

// fn()'s HTML scaled as fight `enc`: getActMultiplier reads the act and category from openPanelInfo, and an event
// panel's fights scale in their own act (the event's panel has none)
function inFightScaling(enc, fn) {
  const saved = openPanelInfo;
  openPanelInfo = Object.assign({}, saved, { act: enc.zone, cat: enc.cat });
  try {
    return fn();
  } finally {
    openPanelInfo = saved;
  }
}

// Zones whose non-boss fights include the enemy (where a Dominion can reach it)
function enemyFightZones(enemyKey) {
  return [...new Set(encountersWithEnemy(enemyKey).filter(e => e.cat !== 'boss').map(e => e.zone))];
}

// Act and category an enemy panel scales in (getActMultiplier reads them from
// openPanelInfo). Unlike an encounter, an enemy has no act of its own: use the
// act being browsed when the enemy fights there, otherwise the first act it
// appears in. 'boss' only when every fight in that act is a boss fight, which
// is what picks act 3's boss multiplier.
function enemyScalingContext(enemyKey, preferredZone) {
  const encs = encountersWithEnemy(enemyKey);
  if (!encs.length) return { act: preferredZone, cat: null };
  const zone = encs.some(e => e.zone === preferredZone) ? preferredZone : encs[0].zone;
  const nonBoss = encs.find(e => e.zone === zone && e.cat !== 'boss');
  return { act: zone, cat: nonBoss ? nonBoss.cat : 'boss' };
}

// ── Dominions ──
// A Dread run's act boss (rolled per run, shown on the map) projects its
// encounter's Dominion onto every other fight in the act. The user picks the
// boss per zone (dreadBosses, set from ui.js); until they do, the zone's
// first boss is assumed. A boss the viewer already knows (knownDreadBosses)
// wins over both.
function zoneDominionBosses(zone) {
  return (encounters[zone]?.boss || []).filter(b => b.dominion);
}

function selectedDominionBoss(zone) {
  const bosses = zoneDominionBosses(zone);
  return bosses.find(b => b.key === knownDreadBosses[zone])
    || bosses.find(b => b.key === dreadBosses[zone]) || bosses[0] || null;
}

// How much of DominionPower `dp` the enemy gets in non-boss encounter `enc`
// (0 = none). Precedence mirrors the Dominion code: mid-fight spawns first
// (Vantom gives spawns 1 even in elites; Waterfall Giant skips spawned
// minions), then "multi" (2+ starting enemies, which Waterfall Giant checks
// before the room type), then the encounter category, then the default.
function dominionAmount(enc, enemyKey, dp) {
  const s = dp.scopes;
  const spawned = enc.spawns.includes(enemyKey);
  if (spawned && 'spawned-minion' in s && enemyDatabase[enemyKey]?.powers.includes('minion')) return s['spawned-minion'];
  if (spawned && 'spawned' in s) return s.spawned;
  const starters = encounterEnemies(enc).filter(k => !enc.spawns.includes(k)).length;
  if (starters > 1 && 'multi' in s) return s.multi;
  if (enc.cat in s) return s[enc.cat];
  return dp.amount;
}

// What the selected Dominions give an enemy at combat start, as
// [{ zone, boss, power, min, max }]. With `enc`: that one fight. Without
// (standalone enemy panel): every non-boss fight the enemy appears in, one
// entry per zone spanning the amounts across those fights.
function enemyDominionGrants(enemyKey, enc) {
  if (!dreadMode) return [];
  const byZone = {};
  for (const c of (enc ? [enc] : encountersWithEnemy(enemyKey))) {
    if (c.cat === 'boss') continue;   // the Dominion is lifted in the boss room
    const boss = selectedDominionBoss(c.zone);
    if (!boss || !boss.dominionPower) continue;
    (byZone[c.zone] = byZone[c.zone] || { boss, amounts: [] }).amounts.push(dominionAmount(c, enemyKey, boss.dominionPower));
  }
  return Object.entries(byZone)
    .map(([zone, z]) => ({ zone, boss: z.boss, power: z.boss.dominionPower.power, min: Math.min(...z.amounts), max: Math.max(...z.amounts) }))
    .filter(g => g.max > 0);
}

// Grants rendered for the STARTS WITH line. A Dominion gives its power with PowerCmd.Apply, so a power that scales
// in multiplayer scales here too (Kaiser Crab's Plating 7 is 35 for three players). `labelZones` names the act on
// each grant (standalone panels of enemies fought in several acts).
function dominionGrantsHtml(grants, enemyKey, labelZones) {
  return grants.map(g => {
    const min = scalePowerAmount(g.power, g.min), max = scalePowerAmount(g.power, g.max);
    const amount = min === max ? `${max}` : `${min}–${max}`;
    const zone = labelZones ? t('zone_prefix', { zone: zoneLabel(g.zone) }) : '';
    return `<span class="dread-value">${zone}${renderPowerRefs(`{${g.power}} ${amount}`, enemyKey)}</span>`;
  }).join(', ');
}

// `marked`: move-name slugs to underline, i.e. the moves a ?moves= link marks
// as current (passed for the attack pattern only)
function renderMoveRefs(text, enemyKey, marked) {
  // Convert <Move Name> to styled span with tooltip (uppercase start avoids matching HTML tags). The ref is
  // the move's English name (its key among the enemy's moves); the span shows the language's name.
  // <Move Name|plain>: the move's name as plain text (a mention, not a reference: no highlight, no tooltip)
  return text.replace(/<([A-Z][^>]*)>/g, (match, full) => {
    const [ref, option] = full.split('|');
    const moves = enemyKey && enemyDatabase[enemyKey] ? enemyDatabase[enemyKey].moves : [];
    const move = moves.find(m => m.name === ref);
    if (option === 'plain') return move ? moveName(enemyKey, move) : tx(ref, 'move name');
    const cls = marked && marked.includes(slugify(ref)) ? 'move-ref move-ref-current' : 'move-ref';
    if (move) {
      const name = moveName(enemyKey, move);
      const intents = renderIntents(move.intent);
      const fx = moveEffectsText(move);
      const effect = fx.dread
        ? markDreadParts(fx, ';', part => renderPowerRefs(txClauses(scaleEffects(part), 'move effect'), null))
        : renderPowerRefs(txClauses(scaleEffects(fx.text), 'move effect').replace(/;/g, '<br>'), null);
      return `<span class="${cls}">${name}<span class="move-tooltip"><span class="move-tooltip-header"><span class="intent-icons">${intents}</span><strong>${name}</strong></span><span class="move-tooltip-effect">${effect}</span></span></span>`;
    }
    return `<span class="${cls}">${tx(ref, 'move name')}</span>`;
  });
}

function renderPowerRefs(text, enemyKey, marked) {
  // First handle move refs (with enemy context for tooltips), then power refs
  let result = renderMoveRefs(text, enemyKey, marked);
  // {power|icon}: the icon without the name. A one-digit amount right after it gets a figure space, so lines
  // like Curse of Knowledge's "{disintegration|icon} 8 or …" / "… 10 or …" line up
  result = result.replace(/(\{\w+\|icon\} )(\d)(?= \p{L})/gu, '$1$2 ');
  result = result.replace(/\{(\w+)(\|icon)?\}/g, (match, key, iconOnly) => {
    const ref = powersRef[key];
    if (!ref) return match;
    const name = powerName(key);
    const tooltip = ref.desc ? `<span class="power-tooltip">${renderInline(powerDesc(key))}</span>` : '';
    const label = iconOnly ? '' : `<span class="starts-with-power">${name}</span>`;
    return `<span class="power-ref"><img class="power-icon-inline" src="media/powers/${ref.image}" alt="${name}" onerror="this.style.display='none'">${label}${tooltip}</span>`;
  });
  return result;
}

// A word's characters as the reader sees them (grapheme clusters): a combining mark stays with its letter (Thai
// vowel and tone marks would otherwise float off on their own animation). Engines without Intl.Segmenter split
// by code point; Jint, the in-game panel's, iterates strings by cluster either way.
const graphemeSegmenter = typeof Intl !== 'undefined' && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
function graphemes(text) {
  return graphemeSegmenter ? Array.from(graphemeSegmenter.segment(text), s => s.segment) : [...text];
}

function wrapCharsWithDelay(content, cssClass, baseDelay) {
  // Static snapshot builds skip the per-char animation spans — plain content
  // (colors/bold already processed) keeps the SEO pages lean.
  if (typeof STATIC_RENDER !== 'undefined' && STATIC_RENDER) return content;
  // Wrap each character in a span with staggered animation-delay for wave effect.
  // Words are grouped in nowrap containers so letters never break across lines.
  let i = 0;
  function wrapChar(ch) {
    const delay = -(i++ * baseDelay).toFixed(2);
    return `<span class="${cssClass}" style="animation-delay:${delay}s">${ch}</span>`;
  }
  // Split into tokens: HTML tags, spaces, or runs of non-space text (words)
  return content.replace(/(<[^>]+>)| |((?:(?!<)[^ ])+)/gs, (m, tag, word) => {
    if (tag) return tag;
    if (m === ' ') return ' '; // normal space allows line break between words
    // Wrap each char in the word, group in a nowrap span
    const chars = graphemes(m).map(ch => wrapChar(ch)).join('');
    return `<span style="white-space:nowrap">${chars}</span>`;
  });
}

// The game's inline images in its text ([img]res://images/packed/sprite_fonts/ironclad_energy_icon.png[/img]):
// the site's copy in media/ui/
function renderGameImages(text) {
  return text.replace(/\[img\]res:\/\/images\/packed\/sprite_fonts\/(\w+)\.png\[\/img\]/g,
    (m, file) => `<img class="power-icon-inline" src="media/ui/${file}.webp" alt="${t(/energy_icon$/.test(file) ? 'energy' : 'star')}">`);
}

// Colors, bold and images in one line of game-style text (power descriptions): renderLore without paragraphs
// or animation. Text with none of them comes out as it went in.
function renderInline(text) {
  if (!text) return text;
  let html = renderGameImages(text).replace(/\[b\](.*?)\[\/b\]/gs, (m, c) => `<strong>${c}</strong>`);
  // Nested tags ([gold][sine]…[/sine][/gold]) come off one level per pass
  for (let prev = ''; prev !== html;) {
    prev = html;
    html = html.replace(/\[(\w+)\]((?:(?!\[\1\]).)*?)\[\/\1\]/gs, (m, tag, c) => { const color = loreColors[tag.toLowerCase()]; return color ? `<span style="color:${color}">${c}</span>` : c; });
  }
  return html;
}

function renderLore(text) {
  if (!text) return '';
  let html = renderGameImages(text);

  // Helper: render color tags (skip effect/structural tags)
  function renderColors(t) {
    return t.replace(/\[(\w+)\](.*?)\[\/\1\]/gs, (m, tag, content) => {
      const color = loreColors[tag.toLowerCase()];
      return color ? `<span style="color:${color}">${content}</span>` : content;
    });
  }

  // Bold tags
  html = html.replace(/\[b\](.*?)\[\/b\]/gs, (m, content) => `<strong>${content}</strong>`);

  // Effect tags: process inner colors+bold+rainbow before wrapping chars
  function processInner(content) {
    let c = content;
    c = c.replace(/\[b\](.*?)\[\/b\]/gs, (m, inner) => `<strong>${inner}</strong>`);
    c = c.replace(/\[rainbow[^\]]*\](.*?)\[\/rainbow\]/gs, (m, inner) => {
      return wrapCharsWithDelay(renderColors(inner), 'lore-rainbow', 0.12);
    });
    c = renderColors(c);
    return c;
  }

  // Per-char animation effects
  html = html.replace(/\[jitter\](.*?)\[\/jitter\]/gs, (m, content) => {
    return wrapCharsWithDelay(processInner(content), 'lore-jitter', 0.17);
  });
  html = html.replace(/\[sine\](.*?)\[\/sine\]/gs, (m, content) => {
    return wrapCharsWithDelay(processInner(content), 'lore-sine', 0.13);
  });
  html = html.replace(/\[fade_in\](.*?)\[\/fade_in\]/gs, (m, content) => {
    return wrapCharsWithDelay(processInner(content), 'lore-fade-in', 0.04);
  });
  html = html.replace(/\[thinky_dots\](.*?)\[\/thinky_dots\]/gs, (m, content) => {
    return wrapCharsWithDelay(processInner(content), 'lore-thinky-dots', 0.10);
  });

  // Rainbow: per-char with staggered hue offset
  html = html.replace(/\[rainbow[^\]]*\](.*?)\[\/rainbow\]/gs, (m, content) => {
    return wrapCharsWithDelay(processInner(content), 'lore-rainbow', 0.12);
  });

  // Parse remaining color tags outside effects
  html = renderColors(html);
  // Split paragraphs on |
  const paragraphs = html.split('|').map(p => `<p>${p.trim()}</p>`).join('');
  return paragraphs;
}

function renderBetaBadge(type, name) {
  const entry = betaChanges[`${type}:${name}`];
  if (!entry) return '';
  const escaped = txClauses(entry.change, 'beta change').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  const patchLabel = entry.patch ? `v${entry.patch}` : `v${siteConfig.betaVersion || '?'}`;
  return ` <span class="beta-badge" data-patch="${entry.patch || ''}">${t('beta_patch')}<span class="beta-tooltip"><strong>${t('beta_changed', { version: patchLabel })}</strong><br>${escaped.replace(/;/g, '<br>')}</span></span>`;
}

// `extraHtml` is already-rendered (unscaled) content appended after the
// monster's own StartsWith — used for Dominion grants.
function renderStartsWith(text, enemyKey, isDread, extraHtml) {
  if (!text && !extraHtml) return '';
  const own = text ? markDread(renderPowerRefs(tx(scaleEffects(text), 'starts with'), enemyKey), isDread) : '';
  const body = [own, extraHtml].filter(Boolean).join(t('list_separator'));
  return `<div class="starts-with-section"><strong>${t('starts_with')}</strong> ${body}</div>`;
}

function renderEnemyReferences(powers, moves, references) {
  const allKeys = [
    ...(powers || []),
    ...(references || []),
    ...moves.filter(m => m.references).flatMap(m => m.references.split(',').map(s => s.trim())).filter(Boolean)
  ];
  if (allKeys.length === 0) return '';
  return renderReferenceSections(allKeys);
}

// A card's rarity (cards.csv Rarity): the icon's alt and title
function rarityLabel(rarity) {
  return `rarity_${rarity}` in siteUi ? t(`rarity_${rarity}`) : rarity;
}

function renderReferenceSections(keys, excludeKeys = []) {
  const excludeSet = new Set(excludeKeys);
  const uniqueKeys = [...new Set(keys)].filter(k => !excludeSet.has(k));

  // Group by category
  const groups = { card: [], power: [], relic: [], potion: [], enchantment: [] };
  for (const key of uniqueKeys) {
    const item = itemsRef[key];
    if (!item) continue;
    if (groups[item.category]) groups[item.category].push(item);
  }

  let html = '';

  // Cards table
  if (groups.card.length > 0) {
    const rows = groups.card.map(card => {
      const iconSrc = cardRarityIcons[card.rarity] || '';
      const rarity = rarityLabel(card.rarity);
      const iconHtml = iconSrc ? `<img class="ref-icon-sm" src="${iconSrc}" alt="${rarity}" title="${rarity}">` : rarity;
      const costDisplay = card.cost === 'Unplayable' ? '-' : card.cost;
      return `<tr>
        <td style="text-align:center">${iconHtml}</td>
        <td><strong>${itemName(card)}</strong></td>
        <td style="text-align:center">${costDisplay}</td>
        <td>${renderLore(itemDesc(card))}</td>
      </tr>`;
    }).join('');
    html += `<h3>${t('ref_cards')}</h3><table>${rows}</table>`;
  }

  // Relics table
  if (groups.relic.length > 0) {
    const rows = groups.relic.map(r => `<tr>
      <td style="text-align:center">${r.image ? `<img class="ref-icon" src="${categoryImagePaths.relic}${r.image}" alt="${itemName(r)}">` : ''}</td>
      <td><strong>${itemName(r)}</strong></td>
      <td>${renderLore(itemDesc(r))}</td>
    </tr>`).join('');
    html += `<h3>${t('ref_relics')}</h3><table><tr><th style="width:36px"></th><th>${t('ref_name')}</th><th>${t('ref_description')}</th></tr>${rows}</table>`;
  }

  // Potions table
  if (groups.potion.length > 0) {
    const rows = groups.potion.map(p => `<tr>
      <td style="text-align:center">${p.image ? `<img class="ref-icon" src="${categoryImagePaths.potion}${p.image}" alt="${itemName(p)}">` : ''}</td>
      <td><strong>${itemName(p)}</strong></td>
      <td>${renderLore(itemDesc(p))}</td>
    </tr>`).join('');
    html += `<h3>${t('ref_potions')}</h3><table><tr><th style="width:36px"></th><th>${t('ref_name')}</th><th>${t('ref_description')}</th></tr>${rows}</table>`;
  }

  // Enchantments table
  if (groups.enchantment.length > 0) {
    const rows = groups.enchantment.map(e => `<tr>
      <td style="text-align:center">${e.image ? `<img class="ref-icon" src="${categoryImagePaths.enchantment}${e.image}" alt="${itemName(e)}">` : ''}</td>
      <td><strong>${itemName(e)}</strong></td>
      <td>${renderLore(itemDesc(e))}</td>
    </tr>`).join('');
    html += `<h3>${t('ref_enchantments')}</h3><table><tr><th style="width:36px"></th><th>${t('ref_name')}</th><th>${t('ref_description')}</th></tr>${rows}</table>`;
  }

  // Powers
  if (groups.power.length > 0) {
    const rows = groups.power.map(p => {
      const iconSrc = `${categoryImagePaths.power}${p.image}`;
      const name = powerName(p.key);
      return `<div class="power-row">
        <img class="power-icon" src="${iconSrc}" alt="${name}" onerror="this.style.display='none'">
        <div class="power-info">
          <span class="power-name">${name}</span>
          <span class="power-desc">${renderInline(powerDesc(p.key))}</span>
        </div>
      </div>`;
    }).join('');
    html += `<div class="powers-section"><h3>${t('ref_powers')}</h3>${rows}</div>`;
  }

  return html;
}

// ══════════════════════════════════════════
// NOTES RENDERING
// ══════════════════════════════════════════

function renderNotes(notes, enemyKey) {
  // Split on literal \n, [info], [bug], [req], [coop] — each tag starts a new line automatically
  const parts = notes.split(/(?=\[info\])|(?=\[bug\])|(?=\[req\])|(?=\[coop\])|\n/);
  const coop = [];
  const reqs = [];
  const infos = [];
  const bugs = [];

  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    // Indented lines become sub-bullets of the previous item
    if (part.startsWith('    ') || part.startsWith('\t')) {
      const lastArr = infos.length > 0 ? infos : bugs.length > 0 ? bugs : reqs;
      if (lastArr.length > 0) {
        lastArr[lastArr.length - 1] += `<div class="note-sub">${tx(trimmed, 'note')}</div>`;
      }
    } else if (trimmed.startsWith('[coop]')) coop.push(tx(trimmed.replace('[coop]', '').trim(), 'note (co-op)'));
    else if (trimmed.startsWith('[req]')) reqs.push(tx(trimmed.replace('[req]', '').trim(), 'note (requirement)'));
    else if (trimmed.startsWith('[info]')) infos.push(tx(trimmed.replace('[info]', '').trim(), 'note'));
    else if (trimmed.startsWith('[bug]')) bugs.push(tx(trimmed.replace('[bug]', '').trim(), 'note (bug)'));
    else infos.push(tx(trimmed, 'note')); // default to info
  }

  let html = '';

  // Co-op badges
  if (coop.length > 0) {
    html += `<div class="note-badges">${coop.map(c => `<span class="note-badge note-coop">\u{1F91D} ${renderPowerRefs(c, enemyKey)}</span>`).join('')}</div>`;
  }

  // Requirements
  if (reqs.length > 0) {
    html += `<div class="note-reqs">${reqs.map(r => `<div class="note-req">\u2726 ${renderPowerRefs(r, enemyKey)}</div>`).join('')}</div>`;
  }

  // Info lines
  if (infos.length > 0) {
    html += `<div class="note-infos">${infos.map(i => `<div class="note-info">\u{1F4A1} ${renderPowerRefs(i, enemyKey)}</div>`).join('')}</div>`;
  }

  // Bug lines
  if (bugs.length > 0) {
    html += `<div class="note-bugs">${bugs.map(b => `<div class="note-bug">\u26A0\uFE0F ${renderPowerRefs(b, enemyKey)}</div>`).join('')}</div>`;
  }

  return html;
}

// ══════════════════════════════════════════
// INTENT ICONS
// ══════════════════════════════════════════

// An intent's label: in English the key itself (what the icons have always been titled); a key the table doesn't
// know (a data typo, which the build warns about) shows as written
function intentLabel(key) {
  return `intent_${key}` in siteUi ? t(`intent_${key}`) : key;
}

function intentImg(key) {
  const src = `media/intents/${key}.webp`;
  const label = intentLabel(key);
  return `<img src="${src}" alt="${label}" title="${label}">`;
}

function renderIntents(intentStr) {
  if (!intentStr) return '';
  return intentStr.split(',').map(i => {
    const key = i.trim();
    let inner;
    if (key === 'multi_attack') {
      inner = intentImg('multi_attack');
    } else if (intentKeys.includes(key)) {
      inner = intentImg(key);
    } else {
      inner = intentImg('unknown');
    }
    return `<span class="intent-icon intent-${key}" title="${intentLabel(key)}">${inner}</span>`;
  }).join('');
}
