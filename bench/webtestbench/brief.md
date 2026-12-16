# WebTestBench run through acceptkit — per-app brief

<!-- 给执行者的说明模板。派发时替换 <BENCH>（跑分目录）、<AK>（acceptkit 仓库路径）、<RUN> <PORT> <CHROME> <NNNN>，以及最后批准那一步的授权人和原话。方法见 docs/benchmark.md -->

You are the test executor for ONE web app from the WebTestBench benchmark. You must use **acceptkit** (the local acceptance-testing toolkit) for every verdict. The score measures how well you find defects: how many of the app's real defects you mark as failed, and how few working features you wrongly mark as failed.

## Hard rules (breaking any invalidates the run)
- **Blind black-box.** Read only `<RUN>/instruction.txt` and what the browser shows. Never open: the dataset and gold answers, the app's source (`<BENCH>/apps/**`), the WebTestBench repo, the score outputs, the ledger, or any other app's run dir.
- **Every verdict through acceptkit.** No verdicts outside acceptkit runs.
- **DOM only.** Read the page through JavaScript run in the page. Do not use screenshots to judge.
- **Data.** The app already has sample data. Create the few records you need to know expected values (a record you made yourself is the easiest source of a correct expected value). Don't build big data sets.
- **Budget.** Aim for at most about 150 shell calls in total. Plan first, then batch actions inside one eval.
- **Commands.** Run every acceptkit command with `export ACCEPTKIT_PROJECT=<RUN>/proj` and cwd `<RUN>/proj`. Shell commands that talk to Chrome need the Bash sandbox disabled (`dangerouslyDisableSandbox: true`).
- **Stay out of the way.** Do not start or kill servers or browsers. They are already running. Do not touch other apps' ports.

Placeholders used below:
- `A` = `node <AK>/bin/acceptkit.mjs`
- `W` = `node <AK>/adapters/web/cli.mjs`

## Step 1 — Explore (read-only)
Read the instruction, then look at the app:

```
$W observe --port <CHROME> --tab localhost:<PORT> --url http://localhost:<PORT>/ --wait 1500 --eval "<JS>"
```

The JS can be an async IIFE that clicks and reads, for example `(async()=>{...; return {...}})()`. It returns JSON.

Useful helpers inside the eval:
- `const s=ms=>new Promise(r=>setTimeout(r,ms));`
- To set React inputs: `const set=(el,v)=>{Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,v);el.dispatchEvent(new Event('input',{bubbles:true}));};`
- To find buttons: `[...document.querySelectorAll('button')].find(b=>b.innerText.trim()==='X')`
- To read dialogs: `document.querySelector('[role=dialog]')`
- Use `[role=option]` / `[role=combobox]` for shadcn selects, and `[role=tab]` for tabs.

Routes: the URL in `--url` reloads the page. Many apps keep state in localStorage, so it survives reloads.

## Step 2 — Property research, then write the checklist as acceptkit cases
First create the plan and let acceptkit list which properties this requirement needs pinned:

```
$A plan new WTB-<NNNN> --no-code --why "WebTestBench 黑盒测评：没有代码改动，按需求描述验整个应用" --requirement-file <RUN>/instruction.txt --title "WebTestBench <NNNN>" --platform web
$A props WTB-<NNNN>
```

Read `docs/property-oracle.md` in the acceptkit repo (`<AK>/docs/property-oracle.md`) once. `props` lists property patterns ordered by how often apps get them wrong, each with the inputs to try, what the expected result looks like and where the expected value must come from. Every listed pattern must end up either claimed by an expect (`oracle.pattern`) or skipped with a reason (`$A props WTB-<NNNN> --skip <id> --why "…"`). Skip only what truly does not apply to this app.

Turn the instruction into **15–25 test items**. Use the same four categories as the benchmark:
- **FT Functionality**: core tasks work with valid input.
- **CS Constraint**: validations, invariants, conflicts.
- **IX Interaction**: UI responses to actions (feedback, state changes).
- **CT Content**: shown content is relevant, complete, and not broken.

Cover every feature the instruction asks for. Missing a requirement costs more than an extra item.

Write one case file per category: `<RUN>/proj/cases/bench-func.case.json`, `bench-cons`, `bench-inter`, `bench-content`. Each test item is one `expect`, with ids `FT-01`, `FT-02`, … `CS-01`, … `IX-01`, … `CT-01`, ….
- The `assert` is one English sentence: what should be true if the feature works.
- Each expect carries an `observe` that performs the action and reads the result in one eval. Its `checks` are predicates on the returned fields, which acceptkit judges.
- Return the raw values you read (texts, numbers, counts before and after) and compare them in `checks` against concrete expected values (`eq "…"`, `contains`, `lt`/`gt`, `any_match`). Do not compare inside the eval and return true/false.
- Every expect that says what is shown, what cannot be done, or what happens after an action carries `oracle: { pattern, from, cite[, probe, valid] }`. `from` is requirement | input | derived | other-screen | convention | owner. A value read from the page under test is not a source: the expected value must come from the instruction, from what you typed, from arithmetic on what you typed, from another screen, or from a common convention.
- Constraint items ("cannot / must / only"): actually enter the value that should be refused (write it in the node `op` or `params` and in `oracle.probe`), then check it was refused (message text and/or record count unchanged). Also enter the just-valid value next to the boundary (today, 0, a different email…) somewhere in the same case and put it in `oracle.valid`; check it is accepted.
- Values you enter inside the observe eval count for `oracle.probe` / `oracle.valid`; they don't need to be repeated in the node `op`. A regex on a single string is `any_match` (prefix `(?i)` for case-insensitive).
- "Survives a reload": put the read-after-reload script in observe param `reload_eval`; its result appears under `after_reload`. Don't call `location.reload()` inside the eval.
- Pages render after navigation: add `"wait_for": "<css selector>"` or `"wait_for": "text:<some text>"` to observe params instead of guessing `wait_ms`.
- Group items under tree nodes. A node `op` is the action in words, e.g. 'On the Sets page click 「New Set」, fill 「Name」, click 「Create」'.

Example case (one item):

```json
{
  "case": "bench-func", "title": "<app>: functionality", "platform": "web", "kind": "acceptance", "input": "real",
  "origin": { "id": "WTB-<NNNN>", "title": "WebTestBench <NNNN>" },
  "why": "WebTestBench checklist, Functionality items",
  "classifications": { "carrier": ["page"] },
  "tree": [ { "op": "On the home page click 「New Set」, fill Name and Description, click 「Create」", "tags": { "carrier": "page" },
    "expect": [ { "id": "FT-01", "assert": "A new parameter set named 「AK Set」 appears in the list after Create",
      "seen_at": "Parameter Sets list on the home page",
      "oracle": { "pattern": "live-update", "from": "input", "cite": "name typed in this step: AK Set; count before + 1" },
      "observe": { "op": "page-text", "params": { "url": "http://localhost:<PORT>/", "wait_for": "text:Parameter Sets",
        "eval": "(async()=>{ const before=...count rows...; ...click, fill 'AK Set', create...; return {added: after - before, names: [...row names...]}; })()" },
        "checks": [ { "pick": "names", "predicate": { "any_eq": "AK Set" } }, { "pick": "added", "predicate": { "eq": 1 } } ] } } ] } ]
}
```

Then:
1. `$A validate bench-func` (and the other three). Warnings marked ⚠ are fine; ❌ must be fixed.
2. `$A props WTB-<NNNN>` — no ❌ left (claimed or skipped with reason).
3. `$A plan add-case WTB-<NNNN> --surface S1 --change "the whole app as described" --new bench-func,bench-cons,bench-inter,bench-content --risk "a described feature is missing or wrong" --uncovered "behavior outside the description"`
   - If `--new` won't take a comma list, add each case separately.
4. `$A plan approve WTB-<NNNN> --by executor --quote "按需求描述逐条核对过用例" --delegated-by <授权人> --delegation-quote "<授权人的原话>" --delegation-scope "WebTestBench 跑分评审单"`

## Step 3 — Run and judge
For each case:
1. `$A run <case> --demand WTB-<NNNN>`. It prints the run id, e.g. `2026-12-07-bench-func-r1`.
2. `$A observe <run>`.
3. Read every verdict line.

If an observe result is wrong because **your eval was wrong** (bad selector, timing), not because the app is wrong:
- Fix the case.
- Start a new run of that case and observe again.
- Never mark an item failed just because your own script broke.
- Verify any fail by looking at the page once more before accepting it.

Cases the eval cannot judge: use `$A record <run> --expect <ID> --status pass|fail|blocked --actual "<what you saw>" --evidence <file the observe or your read produced>`. Run `$A record --help` if unsure.

The benchmark is binary: blocked counts as not passed. Use `blocked` only when you truly cannot exercise the feature.

## Step 4 — Export and report
Run: `node <AK>/bench/webtestbench/export.mjs <RUN> <RUN>/out`

Return, in at most 15 lines:
- the tally printed;
- the number of items;
- any item you're unsure about;
- any acceptkit friction you hit: commands that refused, rules that got in the way, missing features. Be specific; these feed acceptkit improvements.
