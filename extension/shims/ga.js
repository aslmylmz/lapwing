/*
 * Lapwing: licensed under the GNU GPL, version 2. See LICENSE.
 *
 * No-op surrogate for Google Analytics (analytics.js, ga.js), gtag.js and
 * Google Tag Manager (gtm.js). Guard redirects those scripts here instead
 * of blocking them, because many sites wait for a tracking callback
 * (hitCallback, eventCallback, event_callback) before following a link or
 * submitting a form; with the scripts simply blocked those sites hang.
 * Nothing here sends any data anywhere.
 */
(function () {
  'use strict';
  var w = window;
  var noop = function () {};
  var later = function (fn) {
    if (typeof fn !== 'function') return;
    setTimeout(function () {
      try {
        fn();
      } catch (e) {
        /* the page's own callback threw */
      }
    }, 1);
  };

  // analytics.js
  function Tracker() {}
  Tracker.prototype.get = noop;
  Tracker.prototype.set = noop;
  Tracker.prototype.send = function () {
    var last = arguments[arguments.length - 1];
    if (last && typeof last === 'object') later(last.hitCallback);
  };
  var gaName = (typeof w.GoogleAnalyticsObject === 'string' && w.GoogleAnalyticsObject) || 'ga';
  var queued = w[gaName] && w[gaName].q;
  var ga = function () {
    var n = arguments.length;
    if (n === 0) return;
    var first = arguments[0];
    if (typeof first === 'function') {
      later(function () {
        first(new Tracker());
      });
      return;
    }
    var last = arguments[n - 1];
    if (last && typeof last === 'object') later(last.hitCallback);
  };
  ga.create = function () {
    return new Tracker();
  };
  ga.getByName = function () {
    return new Tracker();
  };
  ga.getAll = function () {
    return [new Tracker()];
  };
  ga.remove = noop;
  ga.loaded = true;
  w[gaName] = ga;
  if (queued && typeof queued.length === 'number') {
    for (var i = 0; i < queued.length; i++) ga.apply(null, queued[i]);
  }

  // ga.js (legacy)
  if (!w._gat) {
    w._gat = {
      _getTracker: function () {
        return { _trackPageview: noop, _trackEvent: noop, _setAccount: noop, _setDomainName: noop };
      },
      _createTracker: function () {
        return w._gat._getTracker();
      },
    };
  }
  var gaq = w._gaq;
  w._gaq = {
    push: function () {
      for (var j = 0; j < arguments.length; j++) if (typeof arguments[j] === 'function') later(arguments[j]);
      return 0;
    },
  };
  if (gaq && typeof gaq.length === 'number') for (var k = 0; k < gaq.length; k++) w._gaq.push(gaq[k]);

  // gtag.js and Google Tag Manager: keep dataLayer working, fire callbacks.
  var dl = (w.dataLayer = w.dataLayer || []);
  var fire = function (item) {
    if (!item || typeof item !== 'object') return;
    later(item.eventCallback);
    if (item.length === 3 && item[0] === 'event' && item[2] && typeof item[2] === 'object') later(item[2].event_callback);
  };
  if (!dl.__tmnShim) {
    var push = dl.push;
    for (var m = 0; m < dl.length; m++) fire(dl[m]);
    dl.push = function () {
      for (var p = 0; p < arguments.length; p++) fire(arguments[p]);
      return push.apply(dl, arguments);
    };
    Object.defineProperty(dl, '__tmnShim', { value: true });
  }
  if (typeof w.gtag !== 'function') {
    w.gtag = function () {
      dl.push(arguments);
    };
  }
  w.google_tag_manager = w.google_tag_manager || {};
})();
