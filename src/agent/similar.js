// Other drafts for the same program that may report the same bug: the same asset and weakness,
// or a title sharing at least half its words. Pure, so the agent operations and the console
// use one rule: agents read these before going on, and the hunter sees them before filing.

const STOP = new Set(['the', 'and', 'for', 'with', 'via', 'any', 'can', 'lets', 'into', 'from', 'that', 'this', 'are', 'its', 'when', 'other', 'user', 'users']);
const words = (s) => new Set(String(s || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !STOP.has(w)));

// Newest first, at most `max`.
export function similar(draft, all, max = 5) {
  const mine = words(draft.title);
  return all
    .filter((d) => d.id !== draft.id && d.platform === draft.platform && d.handle === draft.handle)
    .filter((d) => {
      if (draft.asset?.identifier && d.asset?.identifier === draft.asset.identifier && draft.weakness?.id && d.weakness?.id === draft.weakness.id) return true;
      const theirs = words(d.title);
      const shared = [...mine].filter((w) => theirs.has(w)).length;
      return shared / Math.max(1, new Set([...mine, ...theirs]).size) >= 0.5;
    })
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .slice(0, max);
}
