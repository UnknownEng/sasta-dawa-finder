/* /download page (no inline scripts, so the site's Content-Security-Policy allows it).
   /download              -> highlights and starts the customer app (Sasta Dawa Finder)
   /download?app=business -> highlights and starts the pharmacies app (Sasta Dawa for Pharmacies)
   Every visit is one download click in Vercel Analytics, so the APK starts after a short pause. */
(function () {
  window.va = window.va || function () { (window.vaq = window.vaq || []).push(arguments); };
  // iPhone / iPad (iPadOS reports a Mac with touch): an APK can't install there, so don't start one.
  function isIOS() {
    return /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }
  function run() {
    if (isIOS()) {
      var ios = document.getElementById('iphone');
      var t = document.getElementById('dl-title');
      var s = document.getElementById('dl-status');
      if (ios) ios.classList.add('current');
      if (t) t.textContent = 'Sasta Dawa on iPhone';
      if (s) s.textContent = 'Add Sasta Dawa to your Home Screen in 3 taps. The App Store app is coming soon.';
      if (ios && ios.scrollIntoView) ios.scrollIntoView({ block: 'center' });
      return;
    }
    var app = /[?&]app=business(?:&|$)/.test(location.search) ? 'business' : 'customer';
    var link = document.getElementById(app === 'business' ? 'apk-business' : 'apk');
    if (!link) return;
    link.classList.add('current');
    var strong = link.querySelector('strong');
    var name = strong ? strong.textContent : 'the app';
    var title = document.getElementById('dl-title');
    var status = document.getElementById('dl-status');
    if (title) title.textContent = 'Your download is starting…';
    if (status) status.textContent = 'Downloading ' + name + '. If nothing happens, tap it below.';
    setTimeout(function () { location.href = link.href; }, 900);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run);
  else run();
})();
