// GPL-2.0-only. All times in the plan are simulated milliseconds.
export const yours = [
  { time: -95000, text: 'best time to visit kyoto' },
  { time: -31000, text: 'kyoto hotels near gion' },
  { time: 0, text: 'kyoto train pass' },
];

// Index an immutable rehearsal once. Seeking never submits anything or increments a counter.
export function timeline(steps) {
  let time = 0, value = '', clicks = 0, selected = false, scroll = 0;
  const events = [];
  const searches = [];
  const add = (phase, label) => events.push({ time, value, phase, label, count: searches.length, clicks, scroll });
  for (const [i, step] of steps.entries()) {
    const label = `Typing query ${i + 1} of ${steps.length}`;
    add('type', label);
    for (const [delay, key] of step.keys) {
      time += delay;
      if (key === 'enter') break;
      if (key === 'selectAll') selected = true;
      else if (key === 'caretEnd') selected = false;
      else if (key !== 'focus') {
        if (selected) value = '';
        selected = false;
        value = key === 'backspace' ? value.slice(0, -1) : value + key;
      }
      add('type', label);
    }
    searches.push({ time, text: value, decoy: true });
    add('scan', 'Scanning results · skipping ads');
    time += step.scan;
    if (step.read) {
      clicks++;
      add('open', 'Opening an organic result');
      time += 1300;
      const read = `Scrolling and reading · ${Math.round(step.read / 1000)} s`;
      const start = time;
      add('read', read);
      for (const action of step.scroll) {
        if (action.type === 'pause') time += action.ms;
        if (action.type === 'scroll') {
          scroll += action.distance;
          add('read', read);
          time += action.durationMs;
        }
      }
      time = Math.max(time, start + step.read);
      scroll = 0;
      add('back', 'Returning to results');
    } else add('wait', 'Pausing on the results page');
    time += step.wait;
  }
  add('cleanup', 'Removing decoy visits from history');
  time += 4200;
  add('done', 'Session complete · decoy history cleared');
  return { events, searches, duration: time };
}

export function mix(count) {
  const total = yours.length + count;
  return { total, percent: Math.round(yours.length * 100 / total) };
}
