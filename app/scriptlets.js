// Makes the ad blocker's page scripts ("scriptlets") safe to run next to each other.
//
// Ghostery's engine returns every uBlock Origin scriptlet as loose top-level code and runs them
// one by one in the page's global scope. They share helper names (proxyApplyFn, safeSelf,
// class JSONPath, …), so each script replaced the helpers of the ones before it. That left the
// page's Function.prototype.toString calling itself forever, and YouTube's player crashed while
// it was being created: the first video opened after launch stayed blank.
//
//  - Each script now gets its own function scope, the way uBlock Origin itself runs them.
//  - An embedded frame's scripts run in that frame. The library ran them on the main page, so
//    every frame (live chat, sign-in checks) stacked another set of hooks on it.
//
// The main page's scripts still wait until the page has loaded (webContents.executeJavaScript
// does that). Don't run them any earlier: at page start an outdated YouTube rule in the lists
// (the one that rewrites "serverContract") takes effect, and it restarts every video YouTube
// holds back, over and over, so the video never plays.

export const scopeScript = (code) => `(function () {\n${code}\n})();`;

export function fixScriptlets(blocker) {
  const inject = blocker.onInjectCosmeticFilters;
  blocker.onInjectCosmeticFilters = async (event, url, msg) => {
    const page = event.sender;
    const frame = event.senderFrame;
    if (!frame) return; // the frame is already gone
    const target = frame.parent ? frame : page;
    const sender = {
      insertCSS: (css, options) => page.insertCSS(css, options),
      executeJavaScript: (code, userGesture) =>
        target
          .executeJavaScript(scopeScript(code), userGesture)
          .catch((err) => console.error('Shields: page script failed', err)),
    };
    await inject({ sender, senderFrame: frame, frameId: event.frameId, processId: event.processId }, url, msg);
  };
  return blocker;
}
