# HTML5 game example

Two conflicting saves and the schema that merges them:

- `save-local.json` — phone, newer: level 8, but spent 80 of 100 coins.
- `save-cloud.json` — older cloud copy (level 5, 100 coins unspent) that
  also picked up 30 coins earned on a tablet.
- `schema.json` — per-field merge strategies.
- `game.js` — integration sketch: schema, gameplay mutations, and the
  localStorage + cloud-KV sync flow.

A whole-save "keep the higher score" merge would roll the player back to
level 5. Merge them properly from the repository root:

```sh
npm run build
node bin/convergent-save.mjs explain \
  examples/html5-game/save-local.json \
  examples/html5-game/save-cloud.json \
  --schema examples/html5-game/schema.json
```

Merged result: progress 8, coins earned 130 (100 phone + 30 tablet),
coins spent 80, balance 50, achievements from both sides, volume from
the tablet's newer setting. Swap the two files — the result is identical.
