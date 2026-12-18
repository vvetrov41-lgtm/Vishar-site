import { validate } from './measurement-consent.mjs';

// Candidate apex-origin coordinator. One instance must own all operations.
// Cold starts intentionally deny until an explicit confirmed save: a clean journal alone\n// cannot prove that a prior failed durable withdrawal did not occur.
export function createConsentCoordinator({ read, write, journal }) {
  let revision = 0;
  let queue = Promise.resolve();
  let blocked = true;
  function enqueue(task) {
    const result = queue.then(() => journal.exclusive(task));
    queue = result.catch(() => {});
    return result;
  }
  async function refresh() {
    const token = revision;
    return enqueue(async () => {
      if (token !== revision) return null;
      try {
        if (blocked || await journal.pending()) return null;
        const choice = validate(await read());
        return token === revision && !blocked && !(await journal.pending()) && token === revision ? choice : null;
      } catch { return null; }
    });
  }
  function save(value) {
    const choice = validate(value);
    if (!choice) throw new TypeError('Invalid consent');
    const token = ++revision;
    blocked = true;
    return enqueue(async () => {
      if (token !== revision) return null;
      try {
        await journal.begin();
        if (!(await journal.pending()) || token !== revision) return null;
        await write(choice);
        const saved = validate(await read());
        if (token !== revision || JSON.stringify(saved) !== JSON.stringify(choice)) return null;
        await journal.finish();
        if (token !== revision || await journal.pending() || token !== revision) return null;
        blocked = false;
        return saved;
      } catch { return null; }
    });
  }
  return Object.freeze({ refresh, save });
}
