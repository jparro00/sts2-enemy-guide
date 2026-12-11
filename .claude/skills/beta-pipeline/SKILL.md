---
name: beta-pipeline
description: Run the STS2 beta patch pipeline — fetch patch notes, decompile game files, cross-reference changes, update CSVs, and prepare beta branch for deployment.
---

# Beta Patch Update Pipeline

When invoked, run through the following steps for a new STS2 beta patch. If a version argument is provided (e.g. `/beta-pipeline 0.102.0`), use that version. Otherwise, fetch patch notes first to determine the latest version.

## Scope — what this app actually tracks
The app is an **enemy & event reference** (see `README.md`). It only cares about:
- **Enemies** — HP, attack patterns/moves, powers, encounters.
- **Events** — outcomes, requirements (IsAllowed), lore.
- **Cards / relics / potions / enchantments — ONLY when referenced by an event.** These files (`cards.csv`, `relics.csv`, `potions.csv`, `enchantments.csv`) exist solely so event detail views can render the items events give/remove. A card/relic/potion balance change matters **only if a *changed* item is referenced by an event** — verify with `grep -i "<item>" data/event_choices.csv data/events.csv` before acting.

Therefore the huge player-facing card-balance batches and new (multiplayer) deck cards in most patches are **out of scope** — they are deck cards, not event rewards. Do not update `cards.csv` for a deck-card rebalance unless that exact card appears in an event. When in doubt about scope, re-read `README.md` rather than guessing from the CSV file list.

## Step 1: Fetch patch notes
```bash
curl -s "https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/?appid=2868840&count=5&maxlength=99999&feeds=steam_community_announcements"
```
- Parse JSON to find the latest beta patch post by title
- Extract sections: Enemies, Events, Potions & Relics, Ancients, and relevant General/Content changes
- Present the patch notes summary to the user and confirm this is the correct patch before proceeding

## Step 2: Create branch and update config

If a `beta-v{VERSION}` branch already exists, just check it out and skip the rest of this step.

### 2a. Decide what to branch FROM — read master's config, don't assume
The branch source depends on whether an active beta branch already exists. **`master`'s `site-config.json` is the source of truth** — check it first:
```bash
git show master:site-config.json   # look at betaVersion
```

- **`betaVersion` is `""` (empty) → the previous beta was already promoted to live, so there is NO active beta branch.** This new beta is a *between-release* beta. **Branch from `master`:**
  ```bash
  git checkout master && git checkout -b beta-v{VERSION}
  ```
  Master already contains all promoted content (plus any live hotfixes), and its `beta_changes.csv` was reset to header-only on promotion — so this beta's changelog correctly starts fresh. The retired `beta-v*` branches are dead; never branch from them.

- **`betaVersion` names a version (e.g. `"0.106.0"`) → that beta is still active (not yet released).** Branch from the latest beta branch to carry forward all prior beta-only data (CSV rows, assets, changelog):
  ```bash
  PREV=$(git branch -r | grep beta-v | sort -V | tail -1)   # e.g. origin/beta-v0.106.0
  git checkout {PREV} && git checkout -b beta-v{VERSION}
  ```

You can also confirm the situation from git log: a recent `Promote beta ... to live` + `Clear betaVersion ...` pair on master means the last beta was released (→ branch from master).

### 2b. Update `site-config.json` on the **beta** branch
- Set `betaVersion` to the new version string
- Set `isBeta` to `true`

### 2c. If (and only if) you branched from master, re-tag the beta on **master**
When branching from master, `master`'s config has an empty `betaVersion`, so the live→beta cross-link banner is currently off. Restore it by tagging the new beta on master:
- On `master`: set `betaVersion` to `{VERSION}`, but **keep `isBeta: false`** (master stays the live build). Leave `gameVersion` as the live version.
- Commit this on master (local only — do NOT push without asking). This is required so the deploy shows the cross-link banner on live pointing at `/beta/`.
- Then create/populate the beta branch from that updated master.
- (When branching from an active beta branch instead, master already carries the correct `betaVersion` — no master change needed.)

## Step 3: Decompile game files
**From v0.115.0 the PCK no longer ships the game's C# source** (`res://src/**/*.cs` matches nothing, and GDRE says
"no files found that match includes"). Decompile the code from `sts2.dll` with ilspycmd, and take only the text from
the PCK with GDRE.

First keep the previous patch's copy to diff against: `cp -r raw/src raw/localization <scratch>/raw-old/`.

The code (the whole assembly, into nested folders, the same layout the old PCK sources had):
```bash
ilspycmd --nested-directories -p -o "<scratch>/ilspy" \
  -r "/d/Steam/steamapps/common/Slay the Spire 2/data_sts2_windows_x86_64" \
  "/d/Steam/steamapps/common/Slay the Spire 2/data_sts2_windows_x86_64/sts2.dll"
cp -r "<scratch>/ilspy/MegaCrit/Sts2/." raw/src/
```
The English text:
```bash
"/c/Users/jparr/Downloads/GDRE_tools/gdre_tools.exe" --headless \
  "--recover=/d/Steam/steamapps/common/Slay the Spire 2/SlayTheSpire2.pck" \
  "--output=/c/Users/jparr/Documents/claude/sts2/raw" \
  "--include=res://localization/eng/*.json"
```
Files land at:
- `raw/src/Core/Models/{Monsters,Events,Encounters,Powers,Dread,...}/*.cs`
- `raw/localization/eng/*.json`

Then diff against the old copy: `diff -rq --strip-trailing-cr -x '*.uid' <old>/src/Core/Models/<dir> raw/src/Core/Models/<dir>`
for Monsters, Events, Encounters, Dread and Powers, and compare the JSON key by key. Patch notes miss changes,
and the diff catches them. ilspycmd's output matches the old PCK sources line for line, so only real changes show up.

## Step 4: Extract new asset images
Only if the patch adds new powers/relics/potions/enchantments:
- Identify new assets from patch notes or by diffing JSON files against existing data
- Naming conventions:
  - Powers: `res://images/powers/{key}_power.png` -> `media/powers/{key}_power.webp`
  - Relics: `res://images/relics/{key}.png` -> `media/relics/{key}.webp`
  - Potions: `res://images/potions/{key}.png` -> `media/potions/{key}.webp`
  - Enchantments: `res://images/enchantments/{key}.png` -> `media/enchantments/{key}.webp`
  - Events: `res://images/events/{key}.png` -> `media/events/{key}.webp`
- Targeted extraction — include **both** the `.import` stub and its texture under `.godot/imported`. A bare `{name}.png*` include only matches the stub, and GDRE then reports "Successfully converted: 0" and writes no image (hit 2026-11-12). With both, GDRE decodes every texture format (WEBP, S3TC, BPTC) to a real PNG:
```bash
"/c/Users/jparr/Downloads/GDRE_tools/gdre_tools.exe" --headless \
  "--recover=/d/Steam/steamapps/common/Slay the Spire 2/SlayTheSpire2.pck" \
  "--output=<scratch dir>" \
  "--include=res://images/relics/{name}.png.import" \
  "--include=res://.godot/imported/{name}.png-*"
```
- Convert PNG to webp and place in appropriate `media/` folder (`build_thumbs.py` resizes at deploy: relics/powers/potions 64px, events 400px).
- **Event portraits:** the game art is a wide scene (≈3440×1613). The site's 400×400 portraits are the in-game event frame — crop the square `(x=684, y=420, size=1192)` and resize to 400. This rect was recovered by template-matching existing portraits (Zen Weaver, Punch Off) against their game art; both matched it with mean error < 3/255.
- Some new relics/powers ship without art (no `.import` stub exists). Leave the CSV `Image` blank for relics; power icons fail silently.

## Step 5: Cross-reference patch notes against decompiled CS files
For each change mentioned in the patch notes:
- **Enemy changes**: Read CS in `raw/src/Core/Models/Monsters/`, verify HP, move damage, ascension scaling, patterns, powers
- **Event changes**: Read CS in `raw/src/Core/Models/Events/`, verify IsAllowed requirements, choice effects, gold amounts, HP loss
- **Encounter changes**: Read CS in `raw/src/Core/Models/Encounters/`, verify enemy composition
- Use JSON files in `raw/localization/eng/` to verify power descriptions, monster names, event text
- CS pattern: `GetValueIfAscension(Level, ascensionValue, normalValue)` — ascension value comes FIRST

## Step 6: Update CSV data files
Update the relevant CSVs based on verified changes (see `data/README.md` for schemas):
- `data/monsters.csv` — HP, Pattern, Notes, Powers, StartsWith, References. New monsters need a `Key` (slugified display name, e.g. `ruby-raider-axe`) — it becomes the URL slug and image filename; never change an existing Key.
- `data/monster_moves.csv` — Effects, Intent, Notes, References. `Enemy` column holds the monster's `Key`.
- `data/encounters.csv` — Enemies (monster `Key`s, `;`-separated), Composition, Emoji, Category. New encounters need a `Key` (slugified name, plus `-<category>` if the name collides with another encounter).
- `data/events.csv` — Notes (requirements/tags), Acts; `Fights` for an event that starts a fight (an `encounters.csv` row of Category `event`: `data/README.md` → "Event fights")
- `data/event_choices.csv` — Effect, Notes, References
- `data/powers.csv` — if new powers or description changes

### Game ids (`GameIds`, `GameMoves`)
The in-game panel and the game watcher find the current fight's rows by these columns only (schema in `data/README.md` → "Game ids"). For every new or changed row:
- `monsters.csv` `GameIds`: the monster's class name in id form (`AxeRubyRaider` → `AXE_RUBY_RAIDER`).
- `monster_moves.csv` `GameMoves`: the `new MoveState("…")` ids in the monster's `.cs` that this row is (`SWING_1;SWING_2`). Re-check when a patch renames or splits a monster's states.
- `encounters.csv` / `events.csv` `GameIds`: the encounter's / event's class name in id form.
- Game content the site deliberately leaves out goes in `data/game_gaps.csv`.
The mod's build pipeline (SpireCodexBridge repo, `powershell -File tools\build-bridge\build-bridge.ps1`) then checks every id against the installed game and lists anything missing.

### Dread mode data (bosses and Dominions)
Dread values live in optional trailing columns (`DreadHP`, `DreadPattern`, `DreadStartsWith`, `DreadNotes`, `DreadEffects`, `Mode`, `DreadEnemies`, `DreadMulti`, `Dominion`) — schema in `data/README.md` → "Dread mode columns". Every patch:
- `grep -n "IsDread" raw/src/Core/Models/Monsters/*.cs raw/src/Core/Models/Encounters/*.cs` and re-check each boss's Dread-only values (they are written as the ascension value + the Dread bonus, as a single number).
- Re-read `raw/src/Core/Models/Dread/Dominions/*.cs` (decompile `res://src/Core/Models/Dread/**`) and update each boss encounter's `Dominion` text, plus `DominionPower` for Dominions that apply a power to enemies (amount per room type, spawn and minion rules — read `AfterRoomEntered` / `AfterEnemiesEnteredCombat` / `AfterCreatureAddedToCombat`).
- For new or changed encounters, fill `Spawns`: monsters in `AllPossibleMonsters` that `GenerateMonsters()` never returns (plus anything a monster summons that the encounter lists). `DominionPower`'s spawn and `multi` scopes depend on it.
- When a boss move is renamed or retuned, update its `DreadEffects` too — the override replaces the base text wholesale in Dread.
- The Dread columns only exist on branches carrying Dread data; when promoting, they travel with `data/` like everything else.

### CSV formatting rules
- **Always quote fields that contain commas** — wrap the entire field in `"` (e.g. `"attack, buff"`, `"Damage 10; Apply 2 {weak}, 2 {vulnerable}"`)
- Multi-line CSV fields must be wrapped in `"` quotes with closing `"` on the last line
- Ascension scaling format: `base(ascension)` or `min-max(asc_min-asc_max)`
- Move references use `<Move Name>` angle brackets
- Power references use `{power_key}` curly braces
- Note tags: `[info]`, `[bug]`, `[req]`, `[coop]`
- Color tags on significant values: `[red]` for costs/penalties, `[green]` for gains, `[blue]` for quantities, `[gold]` for Gold/card-related terms
  - Example: "Lose all Gold" -> "Lose [red]all[/red] [gold]Gold[/gold]"
- Coop tag format: `[coop]🤝 Decision made as a group in co-op.`
- When removing an enemy entirely, clean up monsters.csv, monster_moves.csv, AND encounters.csv

## Step 7: Update beta_changes.csv
- Add a row for every changed encounter, monster, and event
- Format: `Type,Name,Change,Patch`
  - Type: `encounter`, `monster`, or `event`
  - Name: the entity's **Key** (monsters/encounters: their `Key` column; events: `events.csv` Key)
  - Patch: version number (e.g. `0.101.0`)
- Change description should be concise patch-note style
- If a monster/event was changed in a previous beta patch AND this patch, update the existing row's Change description and set Patch to the latest version

## Step 8: Localization (every language in `js/config.js` LANGS)
The site ships every game language but Arabic. Run these from the repo root, in order, after the CSVs are updated; each one is a gate. **Read `tools/l10n/README.md` first**: it has the tools, the agent recipe for steps 5-7 and the lessons from earlier runs (`data/README.md` → Localization has the data model). The game must be installed at the patch's version.

1. **Extract** the game's text: `node tools/l10n/extract.mjs`. Every `data/loc/game/<lang>.json` is stamped with the game version; the deploy build fails when a stamp is older than the branch's version or differs between languages.
2. **Bind** new rows: `node tools/l10n/bind.mjs` (fills `GameIds` / `GameVars` / `GameOption` where the site's English is the game's; a filled cell stays). If it bound anything, run extract again — the deploy build fails on a game key the extract step never looked for.
3. **Rewording**: `node tools/l10n/check.mjs rewording` lists fields that were the game's text before this extract and aren't now (the game reworded or dropped the string). Default: `--adopt` (descriptions and choice effects take the game's new wording, so every language follows the game's translators). Names and lore aren't adopted automatically: list them for the user.
4. **Formatter**: `node tools/l10n/check.mjs formatter` holds the site's copy of the game's formatter to the game's own DLL (plural forms and numbers per language, every formatted game text). Must say "agree" (needs the .NET 9 SDK).
5. **Translate** what each language needs. With an engine command, steps 5-7 are one run: `node tools/l10n/translate.mjs all --engine="<command>"` (e.g. `python tools/l10n/engines/claude.py`, needs `ANTHROPIC_API_KEY`). In Claude Code without an API key, agents are the engine (`tools/l10n/README.md` → "From Claude Code"): `node tools/l10n/pending.mjs <lang> <work.json>` per language, one translator agent per language in parallel, `node tools/l10n/fill.mjs <work.json> <answers.json>`, `node tools/l10n/merge.mjs <lang> <work.json> --check` until 0 rejected, then without `--check`. Each item carries the game's terms, the game's own text for the same thing (`reference`) and `gameText` (the folder of the game's text in that language). Human translations are never sent or overwritten.
6. **Review** every engine translation: `node tools/l10n/review.mjs blind <lang> <blind.json>` → a NEW agent (never the translator) back-translates without the English → `review.mjs pairs <lang> <blind.json> <judge.json>` → another agent's verdicts (ok / drift + note) → `review.mjs record <lang> <judge.json>`. A judge that flags nothing in a large batch gets a second judge (it happened). A person can keep one: `review.mjs accept <lang> <id> --by=<who>`.
7. **Fix round**, after every language's review is recorded: `node tools/l10n/pending.mjs <lang> <fix.json> --cross` for **every** language, not just the ones that flagged: each redoes its own flagged strings and checks every string flagged in any language (judges miss the same mistake elsewhere: the first run's cross-check corrected 102 strings across languages whose own judges had passed them). Merge, review the changes (step 6), repeat while anything new is flagged. Check a judge's note against the game's text before acting on it.
8. **Prune**: `node tools/l10n/merge.mjs <lang> --prune` for each language (a human translation whose English is gone is kept as "retired").
9. **Gates**: `node tools/l10n/check.mjs report --strict=all` (nothing missing, stale, untracked, unreviewed, flagged, or made with a game name the game has since changed), `node tools/l10n/render-pages.mjs . <pseudo.json> --pseudo` + `node tools/l10n/check.mjs pseudo <pseudo.json>`, and `node build_snapshots.mjs`. When the mod ships with the data: its pipeline (`C:\Users\jparr\Documents\claude\sts2-mods\SpireCodexBridge\tools\build-bridge\build-bridge.ps1 -Live <ref> -Beta <ref>`) renders every page in every language on the site and in the mod and fails on any difference. Never `dotnet build` the bridge's csproj directly: it copies into the real game's `mods\`.

Human translations (from a person): `node tools/l10n/merge.mjs <lang> <work.json> --human --translator=<who>`. From then on engines leave them alone; `--replace-human` overrides that and is the user's call only.

## Step 9: Present changes for review
- Show a summary of all changes made
- Do NOT commit or push — NEVER push to remote unless the user explicitly says to push

## Paths
- Game: `D:/Steam/steamapps/common/Slay the Spire 2/`
- PCK: `D:/Steam/steamapps/common/Slay the Spire 2/SlayTheSpire2.pck`
- GDRE: `C:/Users/jparr/Downloads/GDRE_tools/gdre_tools.exe`
- Repo: `C:/Users/jparr/Documents/claude/sts2/`
- Raw output: `C:/Users/jparr/Documents/claude/sts2/raw/`

## Promotion: releasing a beta to live

When Mega Crit ships the beta as a live patch, promote the active beta branch's content to master (reference: commits `7bf1aba` + `5294d8c`, the v0.107.0 → v0.107.1 promotion):

1. **On `master`**, bring over the beta branch's content — data and media only, never a wholesale merge (beta → master merges are forbidden):
   ```bash
   git checkout master
   git checkout beta-v{VERSION} -- data/ media/
   ```
2. **Fix up `site-config.json` on master**: set `gameVersion` to the new live version (may differ from the beta version, e.g. beta 0.107.0 shipped as 0.107.1); keep `isBeta: false`; set `betaVersion` to `""` (no active beta) — or to the next beta's version if one is already running.
3. **Reset `data/beta_changes.csv` to header-only** (`Type,Name,Change,Patch`) — live has no active beta diff. (The beta branch's copy carried the changelog; it retires with the branch.)
4. Check whether the live patch added content the beta didn't have (patch notes vs beta notes) — usually out of scope (deck cards etc.), but verify enemies/events.
5. Commit on master. Push **only with explicit user approval** (this deploys live).
6. The promoted `beta-v*` branch is now retired — leave it; only the highest `beta-v*` deploys, and its canonicals point at master, so a stale `/beta/` is harmless until the next beta starts.
7. The next beta then follows Step 2a above (branches from master, since `betaVersion` is empty).

## Branch management
- Beta branches deploy to `/beta/` on the site
- Always merge master -> beta, NEVER beta -> master
- When merging, `site-config.json` will conflict — always keep `isBeta: true` on beta
- Push master first when pushing both branches, then merge master into beta, then push beta
- NEVER push to remote unless the user explicitly asks to push
- Always safe to push `test` without asking; never push `master` or `beta-*` without permission

### Deployment flow & branch-file dependencies
- The GitHub Actions workflow lives at `.github/workflows/deploy.yml` and triggers on pushes to `master`, `beta-*`, `test`. **The version of the workflow that actually runs is the one from the branch being pushed.**
- Regardless of which branch triggers it, the workflow does the same job: checks out master fresh into `main-site/`, builds it, then iterates over all `beta-*` and `test` remote branches and builds each one into `_site/beta/` and `_site/test/`. So the deployed output is the same regardless of which branch was pushed — *as long as the workflow content is the same on whatever branch you push.*
- Files-per-branch matrix (memorize this — it's not obvious):
  | File | Effective branch |
  |------|------------------|
  | `robots.txt` | Only master's served at `spirecodex.com/robots.txt`. Copies on beta/test are inert. |
  | `.github/workflows/deploy.yml` | The triggering branch's version runs. Must be up to date on every branch you'll ever push to. |
  | `build_snapshots.mjs` | Each branch's own copy is invoked when the workflow builds that branch. |
- For the canonical-tag SEO strategy: beta's `build_snapshots.mjs` reads from `master-data/` (a directory the workflow copies in from master's `data/` before building beta). For each entity that also exists on master, beta's build emits `rel="canonical"` + `og:url` pointing to the master URL. Beta-only entities get self-canonical.
- The workflow's `Checkout and copy extra branches` step also forces `noindex=true` for `test` only — beta is allowed to be indexed (with canonicals doing the dedup work).
- Before pushing changes that touch workflow / build_snapshots / robots.txt, **propagate them to every branch that will ever be pushed**:
  - Update on master first (commit there).
  - Merge master into the active `beta-v*` branch.
  - Merge master into `test` (fast-forward usually). This is critical — if `test` has the old workflow and someone pushes to it, the old workflow would rebuild beta with `noindex=true` forced, undoing the SEO setup.
  - Don't touch retired `beta-v*` branches (they're dead; no one pushes to them).
- When creating the next beta branch, follow Step 2a's rule: branch from the previous beta **only if it's still active** (unreleased); after a promotion, branch from master. Never branch from a retired beta.
