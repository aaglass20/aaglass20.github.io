// Clicking the toolbar icon on a player tab starts a capture of that tab's sound and opens
// the control window, which does the muting. Closing that window ends the capture.

chrome.action.onClicked.addListener(async tab => {
  try {
    const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id })
    await chrome.windows.create({
      url: `panel.html?tab=${tab.id}&stream=${encodeURIComponent(streamId)}`,
      type: 'popup',
      width: 460,
      height: 760,
    })
  } catch {
    // Already capturing this tab: bring the control window forward instead.
    const views = await chrome.runtime.getContexts({ contextTypes: ['TAB'] })
    const panel = views.find(v => v.documentUrl?.includes('panel.html'))
    if (panel) chrome.windows.update(panel.windowId, { focused: true })
  }
})
