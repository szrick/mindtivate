# Content pipeline

End-to-end path from a Reddit thread to a published, promoted article.

## 1. Research (`scripts/pipeline/1-reddit-research.mjs`)

Scans 5 subreddits per site category by default (40 total —
`DEFAULT_SUBREDDITS_BY_CATEGORY` in the script), so each of the 8
categories (`src/lib/categories.ts`: Body, Food, Mind, Hormones, Love,
Beauty, Sleep, Life Stages) draws from a real spread of communities
instead of one source each:

| Category | Subreddits |
|---|---|
| Body | xxfitness, loseit, bodyweightfitness, Fitness, GYM |
| Food | nutrition, EatCheapAndHealthy, MealPrepSunday, intermittentfasting, volumeeating |
| Mind | mentalhealth, GetMotivated, Anxiety, selfimprovement, DecidingToBeBetter |
| Hormones | WomensHealth, PCOS, Menopause, period, TwoXChromosomes |
| Love | relationship_advice, dating_advice, relationships, Marriage, datingoverthirty |
| Beauty | SkincareAddiction, MakeupAddiction, HaircareScience, 30PlusSkinCare, beauty |
| Sleep | sleep, insomnia, flexibility, stretching, backpain |
| Life Stages | AskWomen, Mommit, beyondthebump, AskWomenOver30, Parenting |

The first 2-3 per row are well-established, high-traffic communities;
the rest are real but smaller/more niche — if one consistently returns 0
candidates, it may just be quieter than expected, or worth swapping via
`--subreddits`. Each result is tagged with a `targetCategory` field
(a hint from which category's search found it, not an authoritative
classification — stage 3 still assigns the article's actual category).
This is a lot more subreddits than before, so a default run takes
noticeably longer and makes many more Arctic Shift requests than the
old single-subreddit-per-category version.

For recent posts, filters for ones that read like a specific, recurring,
answerable problem (regex
heuristics for phrases like "any recommendations", "how do I",
"struggling with"; excludes megathreads and mod posts), and keeps ones
with at least 5 comments as a signal the question resonates. Also drops
any candidate whose thread URL matches an existing article's
`sourceThreadUrl` — drafted or published, status doesn't matter — so a
thread already turned into an article doesn't get drafted again just
because a later run rescans the same subreddits and it's still
recurring/popular. Also reorders the remaining candidates — see
`balanceCandidates()` in the script — so that drafting (which always
takes the first few, by index) spreads across categories and subreddits
instead of always landing on whichever is scanned first (previously
almost always Body/r/xxfitness, since it's first in
`DEFAULT_SUBREDDITS_BY_CATEGORY` and reliably has the most qualifying
posts). The reorder derives its rotation priority from the existing
article corpus itself (least-represented category/subreddit surfaces
first) rather than a separate state file, so it self-corrects as the
site's category balance changes over time. Writes candidates to
`scripts/pipeline/output/research-<timestamp>.json` (gitignored — this
is working data, not published content).

To scope a run to a specific topic or subreddit set (e.g. a weight-loss
batch) instead of editing the script:

```bash
npm run pipeline:research -- --subreddits loseit,xxfitness,nutrition
npm run pipeline:research -- --subreddits loseit --query "weight loss"
```

`--subreddits` overrides the whole default (a flat custom list, not
grouped/tagged by category — for a one-off topic-scoped batch); `--query`
switches from a plain chronological scan to Arctic Shift's keyword
search (title +
selftext) within each scoped subreddit, so results actually match the
topic instead of just whatever's most recent.

Reads from [Arctic Shift](https://arctic-shift.photon-reddit.com/)
(`scripts/lib/arcticshift.mjs`), a free third-party Reddit archive, rather
than Reddit's own API — no Reddit app, approval, or account needed for
this stage. See `docs/SETUP.md` for why (Reddit now gates new OAuth
tokens behind manual approval). A real Reddit app is still required for
stage 6's optional comment-posting, since that inherently needs an
authenticated Reddit session — see that section below.

## 2. Product match (`scripts/pipeline/2-product-match.mjs`)

For each pain point, asks a model (via the [Poe API](https://poe.com/api_key),
`scripts/lib/poe.mjs` — set `POE_API_KEY` and optionally `POE_MODEL`) to
produce a **research brief** — a product category and a search query —
not a specific product or link.

If `CJ_PERSONAL_ACCESS_TOKEN` / `CJ_COMPANY_ID` are set (see docs/SETUP.md
"CJ Affiliate"), each brief is then tried against CJ's Product Search API
(`scripts/lib/cj.mjs`), restricted to advertisers this CJ account has
already joined. A match creates a real product record automatically —
real name, real already-tracked affiliate link, `affiliateStatus: active`
— with no manual step, and stage 3 binds it straight into the article
drafted from the same pain point. Output either way:
`scripts/pipeline/output/product-briefs-<timestamp>.json`, with a
`cjProduct: { slug, name }` field on any entry CJ resolved.

CJ's API can't join a *new* advertiser program on its own — that's a
human decision in CJ's own dashboard, and approval is the advertiser's
call — so a brief that doesn't match an already-joined advertiser falls
back to the same manual step as before, plus a short list of CJ-network
advertisers worth applying to in
`scripts/pipeline/output/cj-advertisers-to-join.json`.

**Manual step (whenever CJ doesn't resolve a brief):** research the
brief, apply to the affiliate program (Amazon Associates, ShareASale, a
new CJ advertiser, a direct brand program, etc.), then create or update a
file in `src/content/products/` — either directly or through Pages CMS's
"Products" collection — with `affiliateStatus` and `affiliateUrl` once
approved. Until then, leave `affiliateStatus: not-applied` (or
`applied`); `ProductCallout.astro` will not render a live link for
anything less than `approved`/`active`.

**Link cloaking:** `ProductCallout.astro` never links straight to
`affiliateUrl` — it links to `/go/<product-slug>`, which the Cloudflare
Worker (`worker/index.ts`) 302-redirects to the real affiliate URL.
`worker/go-links.generated.json` (the slug → URL map the Worker reads)
is regenerated from `src/content/products/*.md` by
`scripts/lib/generate-go-links.mjs`, which runs automatically before
every `npm run build` (see package.json's `prebuild` script) — so it
always reflects the current product records, however they were created
or edited, with no separate sync step. A rotated or expired affiliate
link only ever needs updating on the product record itself; the public
`/go/...` URL never changes.

## 3. Draft (`scripts/pipeline/3-generate-article.mjs`)

Takes one pain point + brief (and, if you pass `--product <slug>`, a real
product record) and, via the [Poe API](https://poe.com/api_key)
(`scripts/lib/poe.mjs`), does three things:

1. **Searches for authority sources** (`POE_SEARCH_MODEL`, a web-search-
   capable Poe bot) — a best-effort lookup for real, currently-reachable
   .gov/.edu/major-health-org URLs relevant to the topic. If this fails or
   returns nothing, drafting continues without citations rather than
   blocking. When sources are found, the article prompt requires the model
   to cite at least one as an inline markdown link, using only the exact
   URLs returned — it's instructed never to invent a URL of its own.
2. **Drafts the article** (`POE_MODEL`) in Mindtivate's editorial voice
   (see `BASE_VOICE_PROMPT` in the script — never diet-culture/fear-based,
   no medical diagnoses, cite only verified sources, one natural product
   mention — this stays fixed no matter which structure template is
   used). `BASE_VOICE_PROMPT` also carries three quality rules that apply
   to every template:
   - **Titles**: specific and genuinely interesting over generic ("A
     Guide to X"), no clickbait/curiosity-gap withholding, aimed at
     under ~60 characters (Google's search-result truncation point)
     where the template's title format allows.
   - **SEO**: work the actual topic into the title and the first 1-2
     sentences (no throat-clearing intro), write the meta description to
     earn the click rather than just restate the title, descriptive
     subheadings — explicitly instructed *against* keyword-stuffing,
     since that reads badly to humans and is penalized by modern search
     ranking anyway.
   - **Sounds human, not AI-generated**: an explicit list of stock
     AI-writing tells to avoid ("delve into," "in today's fast-paced
     world," "game-changer," etc.), vary sentence length, use
     contractions, prefer concrete detail over hedged generalities.

   Two non-fatal post-generation checks back these up (same "trust but
   verify" pattern as the citation check below) — `warnOnTitleLength`
   flags a title over 65 characters, and `warnOnAiClicheLanguage` flags
   any of those stock phrases that slipped through anyway. Neither
   blocks the write; both just print a note so a human reviewer knows to
   look.

   Always writes with `status: draft` and `draft: true` — the
   schema in `src/content/config.ts` defaults to draft too, so a script
   that forgot to set it would still not publish.

   **Structure templates** (`scripts/lib/article-templates.mjs`, chosen
   via `--template <id>`, defaults to `standard`) control shape/length/
   style on top of that fixed voice:
   - `standard` (600-900 words) — open-ended explainer, `##` subheadings
     as content calls for them. The original/default shape.
   - `self-listicle` (1100-1300 words) — modeled on self.com's "[N]
     Simple [Time] Habits That [Benefit]" format: intro (hook + nuance +
     reassurance + list setup) then one `##` per habit (why → what → how,
     ~200-300 words each), no separate conclusion — the last habit
     doubles as the wrap-up. Second-person, short paragraphs,
     conversational connective phrases.
   - `quick-hacks` (800-1200 words) — fast/snackable, Marie Claire
     "hacks" style: very tight intro, 4-6 punchy tips (~120-180 words
     each), minimal science depth, speed-focused framing.
   - `personal-essay` (700-1000 words) — opens grounded in the real
     Reddit poster's actual situation (quoted/paraphrased, explicitly
     attributed to them), pivots into the site's usual third-person
     analysis, closes back on their situation. Deliberately *not* a
     first-person "I tried X" narrative written as the site's own
     experience — that would violate COMPLIANCE.md's rule against
     presenting AI-drafted content as a real personal anecdote under the
     anonymous `mindtivate-team` byline. This template exists to capture
     the engagement value of concrete, specific, emotionally-grounded
     openings without that honesty problem.
   - `myth-vs-fact` (900-1200 words) — 3-5 `## Myth: ...` / **Fact:**
     pairs, each correction specific (numbers/timeframes/mechanisms, not
     "it depends"), myths grounded in real misconceptions from the
     source thread rather than invented strawmen.
   - `ask-the-expert-qa` (900-1200 words) — 4-6 literal question-then-
     answer pairs, phrased the way a real reader would actually ask,
     escalating from basic to nuanced.
   - `self-assessment-checklist` (700-1000 words) — a reflective
     checklist (5-8 items) the reader works through, explicitly framed as
     non-diagnostic, with a "what your answers might mean" section in
     rough bands rather than a verdict.
   - `step-by-step-guide` (800-1100 words) — front-loaded value
     statement, then 4-7 numbered `## Step N:` sections, closing with a
     realistic expectation-setting note instead of a generic sign-off.
   - `comparison` (900-1200 words) — "X vs. Y" format: neutral
     definitions of each option, then key differences, then situational
     ("if X, go with A; if Y, go with B") guidance rather than crowning
     one universal winner.

   The 6 non-`standard`/`self-listicle`/`quick-hacks` templates above
   were derived from research into what actually drives engagement/
   retention in health content (personal essays, myth-correction
   Q&A, expert-Q&A, interactive/checklist formats, how-to structure,
   and comparison content) — see the git history on
   `scripts/lib/article-templates.mjs` for the specific findings behind
   each one.

   Run with an unknown `--template` value to print the current list of
   valid ids. Add a new one by adding an entry to `ARTICLE_TEMPLATES` in
   `article-templates.mjs` — each needs `wordCountTarget`, `maxTokens`,
   and a `guidance` string describing the structure/style; the voice and
   compliance rules apply automatically regardless.

   **Internal links**: before drafting, `listPublishedArticles()` scans
   `src/content/articles/` for existing `status: published, draft:
   false` articles and offers them as internal-link candidates (title +
   `/articles/<slug>/` path + description) — same "here's the exact
   list, never invent one" pattern as external citations. The model is
   told to link only where genuinely relevant (not force one into every
   article) and to cap it around 0-2 links so it reads as a real
   reference, not SEO padding. Draft articles are deliberately excluded
   as link targets — linking to something that might never get published
   would leave a dangling link. `warnOnUnexpectedInternalLinks` is the
   same non-fatal "trust but verify" check as the citation one, flagging
   any `/articles/` link that doesn't match a real known slug.
3. **Sources a hero photo** for the article
   (`src/content/articles/_images/<slug>-hero.webp`), either a real
   stock photo or an AI-generated one. Every downloaded image — AI-
   generated (Poe) or a real stock photo (Pexels/Unsplash) — is
   transcoded to WebP by `downloadImage()` in `scripts/lib/poe.mjs`
   (via `sharp`) for a smaller file size and faster page loads than the
   PNG/JPEG these sources return by default; product images sourced from
   amazon.com go through the same function and get the same conversion.
   - The draft JSON itself includes `heroImageIdeas` — 2-4 short, visual
     concepts specific to *this article's actual topic*, not just its
     category (a preschool-behavior article might suggest "a toddler
     playing with wooden blocks"; a medication one, "a pharmacy shelf
     with medicine bottles"). No extra Poe call — it rides along with the
     same drafting request.
   - **Real stock photo** (`scripts/lib/stockphotos.mjs`, optional
     `PEXELS_API_KEY`/`UNSPLASH_ACCESS_KEY`): tried first for roughly
     half of hero images when at least one is configured. Searches
     Pexels/Unsplash using a random `heroImageIdeas` entry (falling back
     to a short category keyword if none exist), picks randomly among the
     top matches rather than always the top hit, and downloads it. On any
     miss — not configured, no results, a failed download — falls
     straight through to AI generation instead. Unsplash results carry
     required photographer/Unsplash attribution
     (`heroImageSource`/`heroImagePhotographer`/etc. fields,
     rendered by `ArticleLayout.astro`); Pexels doesn't require it but
     gets the same credit line.
   - **AI-generated** (`POE_IMAGE_MODEL`, `generatePoeImage`) — an
     editorial-style lifestyle photograph built from several
     independently-randomized axes rather than one fixed sentence per
     category (which was producing near-identical images within a
     category):
     - **Scene**: `buildSceneCandidates` in the script assembles a pool
       from a resolved solo-subject scene (a randomly rolled ethnicity +
       age range + body type, wearing a category-appropriate clothing
       style, doing one of several category-specific activities, in one
       of several category-specific settings — `HERO_SCENE_HINTS`, each
       a *list* per category, not a single string), a small-group scene
       for categories where that fits (e.g. two friends over coffee for
       Love), every one of the category's person-free object/still-life
       scenes, and every one of this article's own `heroImageIdeas`. One
       is picked at random. Ethnicity especially is chosen explicitly
       (`ETHNICITIES`) rather than left to a vague "diverse" instruction,
       which wasn't reliably producing variety in practice.
     - **Composition, lighting/mood, color palette, and photographic
       style** are then rolled independently on top of whichever scene
       was picked (`COMPOSITIONS`/`LIGHTING_MOODS`/`COLOR_PALETTES`/
       `STYLE_DESCRIPTORS`) — previously these were the same hardcoded
       phrase in every single prompt ("candid, documentary-style... cream,
       muted plum, blush undertones"), which was as much a cause of
       same-y images as the fixed scene text was.
     - A single explicit `NEGATIVE_CONSTRAINTS` line covers both content
       concerns (no sexualized poses, no cliché stock-photo expressions,
       no extreme bodybuilder physiques, no distorted anatomy) and the
       existing strong anti-text instruction (zero typography of any
       kind — a soft "no logos/watermarks" mention wasn't reliably
       keeping text out of generated images in practice).
   - Both paths are non-fatal — a failure just means no hero image. An
     AI-generated image is not real photography of a real person — see
     COMPLIANCE.md; a stock photo is.
4. **Finds a product image on amazon.com** (`POE_SEARCH_MODEL`) — only if
   `--product` is passed and that product record doesn't already have an
   `image` field. This searches amazon.com for a matching real listing and
   downloads its photo (not AI-generated), saved under
   `src/content/products/_images/` and linked into the product's
   frontmatter automatically, with a comment flagging the match as
   **unverified** and noting the matched listing title/URL when found. Also
   non-fatal — no confirmed match just means no image, same as today.
   See COMPLIANCE.md for why this needs a human check (wrong-match risk,
   and rehosting a marketplace image outside Amazon's own API).

## 4. Editorial review & auto-publish (`scripts/pipeline/4-edit-and-publish.mjs`)

Runs on whatever stage 3 just drafted and, once it's satisfied, flips the
article straight to `status: published, draft: false` itself — no human
review step in between for pipeline-authored articles. Five checks, each
non-fatal on its own (a failed check just leaves that one thing as stage
3 left it, logged as a warning, rather than blocking the article):

0. **Editorial critique + rewrite** — asks a stronger Poe bot
   (`POE_EDITOR_MODEL`, defaults to an Opus-class model — a deliberately
   higher-capability choice than `POE_MODEL`'s drafting default, since
   this call's whole job is judging another model's writing) to critique
   the draft: accuracy, specificity, structure, voice, and any
   diet-culture/fear-based/medical-claim red flags. If — and only if —
   the critique actually finds something worth changing, the same bot
   rewrites the article against its own feedback (title/description/body
   can all change; category doesn't). The rewrite is explicitly told to
   preserve every existing link untouched, since link review and
   placement stay entirely stage 4's own job (step 2 below) — a rewrite
   that silently drops a link it was told to keep is logged as a warning
   rather than blocked on, but every step after this one operates on the
   revised title/body, not the original. A rewrite that comes back empty
   or under half the original length is rejected outright and the
   original draft passes through unchanged.
1. **Hero image text check** — sends the generated hero photo to a
   vision-capable Poe bot (`POE_VISION_MODEL`, falls back to `POE_MODEL`)
   and asks whether it has any visible text, words, letters, captions,
   titles, logos, or watermarks baked into it. If so, regenerates the
   image once (reusing stage 3's own `generateHeroImage` — same
   category-based scene hints and ethnicity rotation); if the regenerated
   image still has text, the hero image is dropped entirely rather than
   shipped. An article with no hero image is a normal, supported state.
2. **External link review** — asks Poe to flag any cited source link
   that isn't genuinely relevant to the specific sentence it's attached
   to (the link is removed, the sentence text is left as-is), then does
   a live HTTP check on whatever links remain and strips anything that
   doesn't actually resolve. Two independent passes: relevance is a
   judgment call the model makes, reachability is a mechanical check
   that doesn't depend on the model's opinion.
3. **Internal link top-up** — same "propose an exact `findText` →
   `replaceText` pair against a real, current list of published
   articles" pattern as stage 9 (only applied inline here, so an article
   doesn't have to wait for stage 9's weekly pass to pick up a newer,
   genuinely relevant article). Caps out at 2 total internal links, same
   "0-2 is normal" norm as everywhere else in this pipeline.
4. **Affiliate product match** — if the article doesn't already have a
   `featuredProducts` entry, asks Poe whether any product with a real,
   live affiliate link (`affiliateStatus: approved`/`active`, `affiliateUrl`
   set) is a genuine, specific fit for this article's actual topic — not
   just the same broad category — and attaches it
   (`featuredProducts: [slug]`) if so. `ArticleLayout`/`ProductCallout`
   already render the "Check current price" affiliate button
   automatically once `featuredProducts` is set, so this is the only
   piece needed to make a real affiliate link show up in the article.

If any single article throws partway through processing, nothing is
written for it — every mutation happens in memory, and the file is only
written once at the very end — so it's left exactly as stage 3 drafted
it (still `status: draft`) for manual attention in Pages CMS, rather than
publishing something half-reviewed.

```bash
npm run pipeline:edit                        # every newly-drafted (git-untracked)
                                              # article under src/content/articles
npm run pipeline:edit -- --slug some-article-slug   # just one article, by slug
```

With no `--slug`, target discovery is `git status --porcelain` against
`src/content/articles` — anything showing as untracked (`??`) is treated
as "drafted this run." That naturally scopes auto-publishing to articles
the pipeline itself just wrote: a draft a human is mid-editing in Pages
CMS is already committed to `main`, so it never shows as untracked and
is never touched by this stage. **A manually-created draft is still
review-gated exactly as before** — only pipeline-authored articles skip
the human review step now.

Requires `POE_API_KEY`, and benefits from `POE_EDITOR_MODEL` (an
Opus-class bot for the critique + rewrite pass) and `POE_VISION_MODEL`
(a vision-capable bot for the hero-image text check, falls back to
`POE_MODEL`, which defaults to `Claude-Sonnet-4.5` — itself
vision-capable).

## Publish

Nothing further to run — pushing to `main` triggers Cloudflare's Git
integration, which builds and deploys the site. An article stage 4
published shows up live immediately, and immediately appears in
`/rss.xml`.

## Newsletter signup (automatic)

The signup boxes on the site post to `/api/subscribe`, a route the
Cloudflare Worker itself handles (`worker/index.ts`) by creating the
contact via Resend's API. No pipeline step needed — this runs whenever a
visitor signs up, independent of publishing. See docs/SETUP.md section 7
for the one-time setup (`RESEND_API_KEY` / `RESEND_AUDIENCE_ID` as Worker
variables).

## 5. Pinterest (`scripts/pipeline/5-pinterest-pin.mjs`)

Two-step, human-gated, same shape as stages 6/7 below:

```bash
# 1. Draft: renders the pin image and drafts a title/description. Writes
#    both to scripts/pipeline/pinterest-pin-drafts/<slug>.{png,json}.
#    Two styles, --style photo is the default:
#      photo        article hero photo + gradient scrim + category badge
#                   + Poe-drafted headline/subtext + logo, at Pinterest's
#                   recommended 1000x1500.
#      infographic  a Nano-Banana-2-Lite-generated illustrated background
#                   (POE_INFOGRAPHIC_MODEL, default "Nano-Banana-2-Lite" —
#                   a bot handle, check it's still current at poe.com)
#                   with a real, always-legible content card composited
#                   on top, grounded in the article's actual body text.
#                   Poe picks whichever ONE of four real infographic
#                   layouts actually fits the article -- "list" (generic
#                   takeaways, the safe default), "process" (numbered
#                   steps), "comparison" (two contrasting things,
#                   side-by-side with a "VS" divider), or "stat" (1-3
#                   big callout numbers from real figures the article
#                   states) -- rather than forcing every article into the
#                   same bullet-list shape. The image model is only ever
#                   asked for art, never text -- small baked-in text from
#                   image-gen models is still unreliable
#                   (misspelled/garbled), so the headline and content card
#                   are rendered the same reliable way the photo style's
#                   text already is. See INFOGRAPHIC_SYSTEM_PROMPT /
#                   buildInfographicImagePrompt in 5-pinterest-pin.mjs and
#                   renderInfographicPinImage in pinterest-pin-image.mjs.
npm run pipeline:pin -- --slug your-article-slug [--style infographic]

# 2. Review the .png and .json (edit either if you want), set
#    "approved": true in the .json, then either:
npm run pipeline:pin -- --slug your-article-slug --send    # send just this one, by hand
#    ...or let pinterest-auto-send.yml (below) pick it up automatically.
```

`--send` sends via **this project's own Pinterest app directly**
(`scripts/lib/pinterest.mjs`'s `createPin()`), now that the app has
Pinterest's general (Standard) API access. A Buffer-based fallback
(`scripts/lib/buffer.mjs`) also still exists, kept for reference — that
was the primary path while this app was still on Trial access. The
draft's image goes up as a base64 upload (`imageBase64`), so unlike the
Buffer path there's no dependency on the image already being publicly
fetchable (e.g. via `raw.githubusercontent.com`) before a send can
happen. `createPin()` resolves which board to pin to via
`resolveBoardId()` (category → board from
`scripts/lib/pinterest-boards.json`, falling back to `PINTEREST_BOARD_ID`
for any category without one configured), and on success writes the
resulting pin URL (`https://www.pinterest.com/pin/<id>/`, built from the
response's own `id`) back onto the article's `pinterestPinUrl` field
immediately — unlike Buffer's async send queue, Pinterest's own
`createPin` call is synchronous, so there's no "not available yet" case
to handle.

`.github/workflows/weekly-pinterest-pins.yml` runs the **draft step**
every Monday for up to 5 published articles missing a `pinterestPinUrl`,
opening a PR with the generated images/copy — always `--style photo` on
the scheduled run. A manual `workflow_dispatch` can instead target one
specific article (`slug` input), a different `limit` (e.g. for a
one-time backfill), and/or style (`style` input, `photo` or
`infographic`).

Drafts come out of this workflow with `"approved": true` already set
(the standing default, per explicit decision — the per-pin human-review
step was deliberately dropped from the weekly schedule in favor of full
automation): merging the PR is enough to let a draft start sending.
Pinterest pins have no built-in "unsent draft" state the way Resend
broadcasts do, so the PR diff — the actual pin image, viewable inline on
GitHub — still exists as an *optional* review surface if you want to
catch a bad AI-generated image/copy before it ships; flip a draft back
to `"approved": false` there first if one needs changes. A manual
`workflow_dispatch` can set `autoApprove` to `false` to get the old
review-before-send behavior back for a one-off run.

### Sending: manual or automatic

A draft only ever sends once it's `"approved": true` — by default that
happens automatically as soon as a weekly-pinterest-pins.yml PR merges
(see above), not via a separate manual step. What's optional is *how*
an approved draft actually gets sent:

- **By hand**: `npm run pipeline:pin -- --slug <slug> --send`, run
  locally with `PINTEREST_ACCESS_TOKEN` (or the app-id/secret/
  refresh-token triplet) set.
- **Automatically**: `.github/workflows/pinterest-auto-send.yml` runs
  daily, calls `npm run pipeline:pin -- --send-approved`, and sends every
  draft that's `approved: true` and not yet `sentAt` — capped at
  `MAX_SENDS_PER_RUN` (5) per run with a delay between each send
  (`docs/COMPLIANCE.md` warns against a "scripted bulk-pin loop"; this
  keeps a pile of same-day approvals from turning into a burst of
  simultaneous posts). Needs the same Pinterest credentials as repo
  secrets — see `docs/SETUP.md`.

Either path writes `sentAt`/`pinUrl` onto the draft `.json` and
`pinterestPinUrl` onto the article in the same run, so a draft is never
sent twice.

## 6. Reddit engagement (`scripts/pipeline/6-reddit-engagement-draft.mjs`)

Two-step, human-gated by design:

```bash
# 1. Generate a draft comment (writes a JSON file, posts nothing)
npm run pipeline:engage -- --slug your-article-slug

# 2. Review scripts/pipeline/reddit-comment-drafts/your-article-slug.json,
#    edit the text if needed, re-check the subreddit's current rules, and
#    change "approved": false to "approved": true. Then:
npm run pipeline:engage -- --slug your-article-slug --post
```

`--post` records the resulting `redditCommentUrl` back onto the
article's frontmatter automatically.

See [COMPLIANCE.md](COMPLIANCE.md) for why this isn't a single automated
step — drafting is automated (below), posting never is.

`.github/workflows/weekly-reddit-comment-drafts.yml` runs the **draft
step only** every Monday, for up to 5 published articles that have a
`sourceThreadUrl` but no `redditCommentUrl` yet, and opens a PR with the
results (same shape as the Pinterest workflow above). It also hard-skips
any article whose `sourceSubreddit` is on the permanently-excluded list
from `docs/COMPLIANCE.md` (`find-uncommented-articles.mjs`'s
`NEVER_COMMENT_SUBREDDITS`) — that policy applies regardless of whether a
human or a schedule is doing the finding, so it's enforced in code, not
left to review to catch. Requires `POE_API_KEY` as a repository
secret.

## 7. Newsletter broadcast (`scripts/pipeline/7-newsletter-broadcast.mjs`)

Emails subscribers when an article publishes — the "notify people on a
new post" piece that Sender's RSS-to-email automation used to handle,
rewritten against Resend since subscribers now live there (see "Newsletter
signup" above).

**Fully automatic as of `newsletter-auto-send.yml`** (per explicit
decision — the per-article human-review gate was deliberately dropped,
unlike stage 6's Reddit drafts): any push to `main` touching
`src/content/articles/**` finds every published article still missing
`newsletterSentAt` (via `find-un-newslettered-articles.mjs`, capped at a
few per run) and sends its "new article" email immediately — no PR, no
approval step. The article itself already went through stage 4's review
before `status: published`; this workflow just announces it. Each send
records `newsletterSentAt` back onto the article's frontmatter so it
isn't emailed twice.

The original two-step, human-gated CLI flow still works for a manual
one-off (e.g. re-sending for an article that somehow never got one, or
drafting one to review/edit before sending by hand):

```bash
# 1. Draft a subject + teaser with Poe (writes a JSON file, sends nothing)
npm run pipeline:newsletter -- --slug your-article-slug

# 2. Review scripts/pipeline/output/newsletter-broadcast-drafts/your-article-slug.json
#    — edit subject/teaser/html if needed, change "approved": false to
#    "approved": true. Then:
npm run pipeline:newsletter -- --slug your-article-slug --send

# Or skip both steps and draft + send immediately, same as the automated
# workflow does (this also records newsletterSentAt):
npm run pipeline:newsletter -- --slug your-article-slug --auto-send
```

Requires `RESEND_API_KEY`, `RESEND_AUDIENCE_ID`, and `RESEND_FROM_EMAIL`
in `.env` — see `.env.example` and docs/SETUP.md section 7. For the
scheduled workflow, the same three are needed as repo secret
(`RESEND_API_KEY`, alongside `POE_API_KEY`) and repo variables
(`RESEND_AUDIENCE_ID`, `RESEND_FROM_EMAIL`, `POE_MODEL`) — same as
section 7's step 6 and `weekly-digest.yml`'s requirements.
`RESEND_FROM_EMAIL`'s domain must be a verified sending domain in Resend
(Domains → Add Domain in the Resend dashboard, then add the DNS records
it gives you via Cloudflare's DNS tab), or sending will fail.

## 8. Weekly digest (`scripts/pipeline/8-weekly-digest.mjs`)

Lists whatever articles have `status: published` and a `pubDate` in the
last 7 days, sorted newest first, then has Poe draft the actual email
copy for them: a subject line, a one-line intro, and a per-article hook.
Deliberately not the articles' on-page SEO descriptions reused verbatim —
those are written to read well as search snippets, and reusing several of
them back to back in one email tends to read repetitive (see the system
prompt at the top of the script for the exact rules it's drafting under).

Unlike stage 7, there's no local JSON file to approve — the review
checkpoint is Resend itself: this script creates the broadcast with
`send: false`, so it lands as an unsent draft in Resend's dashboard
(Broadcasts tab) — open it there, edit the drafted copy with Resend's own
editor if you want, and send it whenever you're ready.

```bash
npm run pipeline:digest              # respects weeklyDigestEnabled (site.yml)
npm run pipeline:digest -- --force   # run even if the toggle is off
npm run pipeline:digest -- --dry-run # print the drafted subject/intro/hooks, create nothing in Resend
```

Requires `POE_API_KEY` (drafting) in addition to the `RESEND_*` vars
stage 7 uses.

Gated by `weeklyDigestEnabled` in `src/content/settings/site.yml` — off by
default, toggle it via Pages CMS → Site settings (no git needed). Requires
the same `RESEND_API_KEY` / `RESEND_AUDIENCE_ID` / `RESEND_FROM_EMAIL` as
stage 7.

## 9. Internal link backfill (`scripts/pipeline/9-backfill-internal-links.mjs`)

Stage 3's internal-link candidates are whatever else was already
published *when that article was drafted*, and stage 4's own top-up pass
only ever runs once, right after drafting — an early article can still
end up permanently under-linked once plenty of genuinely relevant
articles exist later. This stage retroactively fixes that: it finds published
articles with fewer than 2 internal links (the same "0-2 is normal, more
reads as SEO padding" norm stage 3 uses), oldest first, and asks Poe to
propose 0-2 new inline links per article against the *current* full list
of other published articles.

Rather than trusting the model to reproduce a whole rewritten article
(risking it subtly altering already-reviewed prose it wasn't asked to
touch), it proposes each addition as an exact `findText` → `replaceText`
pair — a real sentence from the article, verbatim, with a link woven in.
The script only applies an addition if `findText` matches the current
body *exactly once* and `slug` is a real candidate from the list; anything
else is skipped with a warning rather than guessed at. A successful run
also bumps the article's `updatedDate`.

```bash
npm run pipeline:relink                       # up to 5 oldest under-linked articles
npm run pipeline:relink -- --limit 10
npm run pipeline:relink -- --slug some-article-slug   # just one article
```

Requires `POE_API_KEY`. Since this edits already-*published* files
directly (not a new draft), review the diff like any other content
change before merging — see the scheduled workflow below.

## 10. Hero image regeneration (`scripts/pipeline/10-regenerate-hero-images.mjs`)

A one-off/occasional bulk backfill, not part of the daily pipeline: it
regenerates *every* existing article's hero image using the current
hero-image system (stage 3's independently-randomized scene/
composition/lighting/palette/style, or a real Pexels/Unsplash stock
photo) and saves it as WebP. Useful after a change to the hero-image
prompt/scene system itself (like the move from one fixed sentence per
category to the richer randomized version) — existing articles keep
whatever image they were originally drafted with until something
explicitly regenerates it.

For each article with a `heroImage` set, it calls the same
`generateHeroImage()` stage 3 and stage 4 both use, deletes the old
image file once the new one is written, and updates `heroImage`,
`heroImageAlt`, `updatedDate`, and all four attribution fields
(`heroImageSource`/`heroImagePhotographer`/etc.) — set if the new image
is a real stock photo, explicitly cleared if it's AI-generated, so a
stale credit from a previous run never lingers on an image that's no
longer used. Non-fatal per article: a failure leaves that one article's
existing hero image untouched rather than blocking the rest of the run.

```bash
npm run pipeline:regen-heroes                       # every article with a heroImage set
npm run pipeline:regen-heroes -- --limit 5
npm run pipeline:regen-heroes -- --slug some-article-slug   # just one article
```

Requires `POE_API_KEY` (and benefits from `PEXELS_API_KEY`/
`UNSPLASH_ACCESS_KEY`, same as stage 3). Each run spends a real API call
per article, so it's manual-only — see `regenerate-hero-images.yml`
below, no cron.

## 11. Analytics digest (`scripts/pipeline/11-analytics-digest.mjs`)

Another maintenance/utility script, not part of the daily content
pipeline: emails a daily summary (visits, page views, top pages/
referrers/countries/device types) of the previous UTC day's Cloudflare
Web Analytics to `ANALYTICS_DIGEST_EMAIL` via Resend. Not human-gated
like stages 5-8 — this is a private report to the site owner, never
published or posted anywhere, so it just sends every run rather than
waiting on an approval step. If the Cloudflare query itself fails (bad
token, wrong tag, or the GraphQL schema having drifted — see the NOTE at
the top of `scripts/lib/cloudflare-analytics.mjs`), it still emails a
"digest failed" notice with the actual error rather than staying silent,
and exits non-zero so the GitHub Actions run shows failed too.

```bash
npm run pipeline:analytics                    # yesterday (UTC)
npm run pipeline:analytics -- --date 2026-09-06
```

Requires `CF_API_TOKEN`, `CF_ACCOUNT_TAG`, `CF_SITE_TAG`,
`ANALYTICS_DIGEST_EMAIL`, `RESEND_API_KEY`, `RESEND_FROM_EMAIL` — see
`docs/SETUP.md` section 7a for how to get each one. Also requires
`PUBLIC_CF_BEACON_TOKEN` to be set at **build time** (baked into
`BaseLayout.astro`'s `<head>`) — without it, no Web Analytics data is
being collected at all, so the digest would just report zeros
indefinitely rather than erroring (Cloudflare's API doesn't distinguish
"no beacon installed" from "a quiet day").

## 12. YouTube Shorts (`scripts/pipeline/12-youtube-short.mjs`)

Two-step, human-gated, same shape as stage 5 above — but unlike
Pinterest's draft (a local PNG/JSON a PR diff shows directly), a Short's
"draft" is a real upload to YouTube, just with `privacyStatus: private`
so nothing is public yet:

```bash
# 1. Draft: Poe writes a 2-beat, 35-55 word script -- beat 1 is a hook
#    plus the start of one specific point, deliberately left unresolved
#    (an open loop), beat 2 is a one-line CTA naming mindtivate.com --
#    plus a B-roll search query per beat. Each beat is synthesized by
#    ElevenLabs SEPARATELY (its own audio + its own word-level
#    timestamps), so there's no cross-beat word-counting to drift out of
#    sync. Each beat then sources its own real Pexels/Pixabay stock video
#    clips (falling back to a plain branded card if neither source has a
#    match) -- stitching together up to 3 distinct clips to cover the
#    beat's full audio length rather than looping one short clip, only
#    repeating a clip if real sources are genuinely exhausted -- and is
#    assembled by ffmpeg as one self-contained clip -- its own audio, video, and
#    burned-in word-synced captions (2-3 word bursts, brand colors) all
#    muxed in a single pass. The beat clips are then concatenated
#    (stream-copied, no re-encoding) into the final video, which uploads
#    straight to YouTube as a private video. Poe then separately writes
#    a thumbnail concept and generates the actual image (Nano-Banana
#    Lite by default), which gets set as the video's custom thumbnail --
#    non-fatal if it fails (wrong scope on the refresh token, channel not
#    phone-verified, etc.): the draft records thumbnailSet/thumbnailError
#    and the video just keeps YouTube's own auto-generated thumbnail.
#    Writes scripts/pipeline/youtube-short-drafts/<slug>.json (script
#    text, B-roll attributions, thumbnail concept, the private video's
#    youtubeStudioUrl) -- never the video file itself, which isn't
#    committed to the repo at all.
npm run pipeline:short -- --slug your-article-slug

# 2. Watch the private video at the draft's youtubeStudioUrl -- the JSON
#    diff alone doesn't show you the finished video, unlike a Pinterest
#    pin's PNG. Edit the script/approve in the .json if you want, set
#    "approved": true, then either:
npm run pipeline:short -- --slug your-article-slug --publish   # publish just this one, by hand
#    ...or let youtube-auto-publish.yml (below) pick it up automatically.
```

`--publish` flips the already-uploaded video's `privacyStatus` from
`private` to `public` via `scripts/lib/youtube.mjs`'s `publishVideo()` —
it never re-uploads anything, just changes visibility on the video
that's already sitting there. On success it writes `publishedAt`/
`publicUrl` onto the draft `.json` and `youtubeShortUrl` onto the
article's frontmatter, same "never sent twice" shape as Pinterest's
`sentAt`/`pinterestPinUrl`.

`.github/workflows/weekly-youtube-shorts.yml` runs the **draft step**
every Wednesday for up to 2 published articles missing a
`youtubeShortUrl` (kept low by default — each Short costs real
ElevenLabs/compute time, unlike a Pinterest pin), opening a PR with the
JSON draft record(s). Unlike Pinterest's weekly workflow, `autoApprove`
here defaults to **false** — this format doesn't have Pinterest's track
record yet, so a human should watch several private uploads before
trusting the schedule to auto-approve.

### Publishing: manual or automatic

- **By hand**: `npm run pipeline:short -- --slug <slug> --publish`, run
  locally with the YouTube OAuth env vars set (see `docs/SETUP.md`).
- **Automatically**: `.github/workflows/youtube-auto-publish.yml` runs
  daily, calls `npm run pipeline:short -- --publish-approved`, and
  publishes every draft that's `approved: true` and not yet
  `publishedAt` — capped at `MAX_PUBLISHES_PER_RUN` (4) per run. Unlike
  Pinterest's cap (a spam-policy choice), this one tracks YouTube Data
  API's real daily quota ceiling (~6 uploads/day on the default 10,000
  units) — raising it needs a quota increase from Google, not just
  editing a constant.

## Scheduled automation

`.github/workflows/content-pipeline.yml` runs stages 1–4 every 2 days —
research, product-brief matching, drafting the top candidate, then the
automated editor (stage 4) reviews and publishes it — and, once `npm run
build` still succeeds with the resulting file(s), commits and pushes
straight to `main`. No PR, no merge step, and (for pipeline-authored
articles specifically) no human review step either — see stage 4 above
for what the editor checks before publishing, and how a per-article
failure there leaves that one article as a draft instead. The
build-first-abort-otherwise step is still the real safety net regardless
of publish state: Astro validates every article's frontmatter against
the schema at build time, so a malformed file would otherwise break the
live site's build the moment it landed on `main`. If the build fails,
nothing is committed; today's candidates get reconsidered on a future
run via the same dedup logic that skips already-covered threads.
Requires `POE_API_KEY` (stages 2–4 all run on Poe) as a repository
secret, and benefits from `POE_VISION_MODEL` (see stage 4). It never
touches stages 5, 6, or 7.

`.github/workflows/weekly-digest.yml` runs stage 8 every Monday. It's
always safe to run — `weeklyDigestEnabled` being off, or there being
nothing new to report, both make it a no-op — so unlike the workflow
above, there's nothing to gate it from running unconditionally.

`.github/workflows/weekly-pinterest-pins.yml` runs stage 5's **draft
step only** every Monday, for up to 5 published articles missing a
`pinterestPinUrl`, and opens a PR with the results (see stage 5's section
above). `.github/workflows/pinterest-auto-send.yml` runs daily and sends
any draft already marked `approved: true` (capped at 5/run) — see stage
5's "Sending: manual or automatic" section.

`.github/workflows/weekly-reddit-comment-drafts.yml` runs stage 6's
**draft step only** every Monday, for up to 5 published articles missing
a `redditCommentUrl`, and opens a PR with the results (see stage 6's
section above).

`.github/workflows/weekly-internal-links.yml` runs stage 9 every Monday,
for up to 5 under-linked published articles, and opens a PR with the
resulting edits (see stage 9's section above).

`.github/workflows/regenerate-hero-images.yml` runs stage 10 —
**`workflow_dispatch` only, no schedule.** Each run spends a real API
call per article, so this is deliberately not automated; trigger it
manually (optionally scoped to one article or a limit via its inputs)
whenever the hero-image system itself changes enough to be worth
backfilling onto existing articles. Same build-first-abort-otherwise
safety net, straight to `main` like `content-pipeline.yml`.

`.github/workflows/analytics-digest.yml` runs stage 11 daily at 13:00
UTC — see stage 11's section above.

`.github/workflows/weekly-youtube-shorts.yml` runs stage 12's **draft
step only** every Wednesday, for up to 2 published articles missing a
`youtubeShortUrl`, and opens a PR with the JSON draft record(s) — see
stage 12's section above. `.github/workflows/youtube-auto-publish.yml`
runs daily and publishes any draft already marked `approved: true`
(capped at 4/run) — see stage 12's "Publishing: manual or automatic"
section.

`POE_API_KEY` is required by all of the above and by stage 7 (newsletter
broadcast drafts) — every drafting step in this pipeline goes through
Poe (`scripts/lib/poe.mjs`), not a direct Anthropic client, so there's
one credential for all of it. See `docs/SETUP.md` section 3.
