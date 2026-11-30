// Passes the player's "now playing" reports to the control window, only while it is open.

let port = null

chrome.runtime.onConnect.addListener(p => {
  if (p.name !== 'stadium-edit') return
  port = p
  p.onDisconnect.addListener(() => { if (port === p) port = null })
})

window.addEventListener('message', e => {
  if (e.source !== window || !e.data?.__stadiumEdit || !port) return
  try { port.postMessage(e.data.__stadiumEdit) } catch { port = null }
})
