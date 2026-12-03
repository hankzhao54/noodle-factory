// Phone: list tables turn into cards (CSS, class "mc"). Each cell gets its column's
// header as data-label so the card can show "On hand · 26.9 kg" without the table head.
// Applies to every .table inside a .table-wrap except tables with their own phone layout.
const SKIP = ['orders-table', 'lots-table', 'tier-table', 'no-mc']

function label(table) {
  if (SKIP.some(c => table.classList.contains(c))) return
  table.classList.add('mc')
  const heads = []
  table.querySelectorAll(':scope > thead > tr:last-child > th').forEach(th => {
    const n = th.colSpan || 1
    for (let i = 0; i < n; i++) heads.push(th.textContent.trim())
  })
  table.querySelectorAll(':scope > tbody > tr, :scope > tfoot > tr').forEach(tr => {
    let col = 0
    for (const td of tr.children) {
      const span = td.colSpan || 1
      if (span > 1) td.classList.add('mc-full')
      else if (heads[col] && td.dataset.label !== heads[col]) td.dataset.label = heads[col]
      col += span
    }
  })
}

export function installMobileTables() {
  let queued = false
  const run = () => { queued = false; document.querySelectorAll('.table-wrap > table.table').forEach(label) }
  const obs = new MutationObserver(() => { if (!queued) { queued = true; requestAnimationFrame(run) } })
  obs.observe(document.body, { childList: true, subtree: true, characterData: true })
  run()
}
