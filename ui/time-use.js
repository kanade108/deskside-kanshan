function showTimeUse(box, report, isToday) {
  const { recordedMs, distribution } = report;
  const active = distribution.filter(item => item.duration > 0);
  const heading = el('div', undefined, 'sectionhead');
  heading.append(el('h2', isToday ? '今日时间分布' : '当日时间分布'));
  if (box.id==='activityUse') heading.append(el('small', recordedMs ? '已记录 ' + durationText(recordedMs) : '尚无记录'));
  const bar = el('div', undefined, 'use-bar');
  bar.setAttribute('aria-hidden', 'true');
  const legend = el('ul', undefined, 'use-legend');
  for (const item of active) {
    const percent = Math.round(1000 * item.duration / recordedMs) / 10;
    const amount = percent ? percent + '%' : '<0.1%';
    const segment = el('span', undefined, 'use-' + item.kind);
    segment.style.flexGrow = String(item.duration / recordedMs);
    segment.title = item.label + ' ' + amount + ' · ' + durationText(item.duration);
    bar.append(segment);
    const entry = el('li');
    entry.append(el('i', undefined, 'use-' + item.kind), el('span', item.label),
      el('strong', amount), el('small', durationText(item.duration)));
    legend.append(entry);
  }
  box.replaceChildren(heading, bar, legend);
}

function footprintTime(block) {
  const start = clockText(block.started);
  const end = clockText(block.ended);
  const label=el('time',start);
  label.dateTime=new Date(block.started).toISOString();
  if (start!==end) label.append(el('span','–'+end));
  return label;
}

function detailedFootprint(block) {
  const line = el('div', undefined, 'logrow');
  const desc = el('div');
  desc.append(el('strong', block.app));
  const detail = block.summary || block.title;
  if (detail && detail !== block.app) desc.append(el('p', detail));
  if (block.captured)
    desc.append(el('small', '取图 ' + block.captured + ' 张 · 已识别 ' + block.recognized + ' 次'));
  if (block.goal) desc.append(el('small', '当时的目标 · ' + block.goal));
  line.append(footprintTime(block), desc, el('span', durationText(block.duration), 'elapsed'));
  return line;
}

function compactFootprint() {
  const row = el('details', undefined, 'compact-log');
  const summary = el('summary', undefined, 'logrow');
  const panel = el('div', undefined, 'footprint-details');
  let block;
  let lastRequest;
  let lastRevision;
  async function load() {
    if (!row.open || lastRequest === block) return;
    const request = lastRequest = block;
    try {
      const items = await api.action('footprint-details', { started: request.started, ended: request.ended });
      if (lastRequest === request) panel.replaceChildren(...items.map(detailedFootprint));
    } catch (error) {
      if (lastRequest === request) {
        lastRequest = null;
        panel.textContent = error.message;
      }
    }
  }
  row.addEventListener('toggle', load);
  row.append(summary, panel);
  row.updateBlock = (next, revision) => {
    if (lastRevision === revision && block?.ended === next.ended) return;
    lastRevision = revision;
    const changed = block?.ended !== next.ended || block?.duration !== next.duration ||
      block?.inferredMs !== next.inferredMs || block?.interruptionMs !== next.interruptionMs ||
      block?.examples.join('、') !== next.examples.join('、');
    block = next;
    if (changed) {
      const label = el('strong', block.label, 'activity-label');
      label.prepend(el('i', undefined, 'use-' + block.kind));
      const desc = el('div');
      desc.append(label);
      const details = [...block.examples];
      if (block.interruptionMs) details.push('含 ' + durationText(block.interruptionMs) + ' 短暂切换');
      if (details.length) desc.append(el('small', details.join(' · ')));
      if (block.inferredMs) desc.append(el('small', '其中 ' + durationText(block.inferredMs) + ' 与相邻画面相同'));
      summary.replaceChildren(footprintTime(block), desc, el('span', durationText(block.duration), 'elapsed'));
    }
    void load();
  };
  return row;
}

function showFootprints(box, blocks, compact, revision) {
  if (!blocks.length) {
    box.replaceChildren(el('div', '这一天还没有时间足迹。', 'empty'));
    return;
  }
  if (!compact) {
    box.replaceChildren(...blocks.map(detailedFootprint));
    return;
  }
  // Keep open sections and keyboard focus when fresh observations arrive.
  const existing = new Map(Array.from(box.children, row => [row.dataset.period, row]));
  let cursor = box.firstElementChild;
  for (const block of blocks) {
    const key = block.started + '/' + block.label;
    const row = existing.get(key) || compactFootprint();
    row.dataset.period = key;
    row.updateBlock(block, revision);
    if (row !== cursor) box.insertBefore(row, cursor);
    cursor = row.nextElementSibling;
  }
  while (cursor) {
    const next = cursor.nextElementSibling;
    cursor.remove();
    cursor = next;
  }
}
