// Smooth driving view. The phone reports a position about once a second; drawn as-is, the arrow
// jumps 15 m at a time. Here the arrow rolls along the route at the current speed on every frame,
// and each new GPS fix only nudges it, so the arrow, its heading and the camera all move together.
"use strict";

const Glide = {
  raf: 0,
  route: null,        // route being driven (null = not driving)
  along: 0,           // metres along the route where the arrow is drawn
  v: 0,               // current speed, m/s
  vd: 0,              // speed the arrow is drawn with
  HOLD: 4,            // seconds to keep rolling when a GPS fix is late
  fix: null,          // last GPS fix {lat, lon, heading, along, t}
  free: false,        // off the route: follow the raw GPS instead of the line
  offFixes: 0,
  off: [0, 0],        // leftover [lon, lat] gap, faded out after a reroute or a jump
  pos: null,          // drawn position [lon, lat]
  head: null,         // drawn heading
  cam: null,          // camera state while following
  touching: false,    // a finger is on the map: hold the camera still so it can be dragged

  /* ----- geometry along the route ----- */
  _i: 0,
  at(s) {
    const { cum, coords } = this.route;
    s = Math.max(0, Math.min(cum[cum.length - 1], s));
    let i = Math.min(this._i, cum.length - 2);
    while (i > 0 && cum[i] > s) i--;
    while (i < cum.length - 2 && cum[i + 1] < s) i++;
    this._i = i;
    const L = cum[i + 1] - cum[i], f = L > 0 ? (s - cum[i]) / L : 0;
    return [coords[i][0] + f * (coords[i + 1][0] - coords[i][0]), coords[i][1] + f * (coords[i + 1][1] - coords[i][1])];
  },
  // direction of the road from `back` metres behind to `ahead` metres in front: corners become curves
  dir(s, back, ahead) {
    const end = this.route.cum[this.route.roadEnd];
    const a = this.at(Math.max(0, Math.min(s, end) - back)), b = this.at(Math.min(end, s + ahead));
    const dx = (b[0] - a[0]) * Geo.KX, dy = (b[1] - a[1]) * Geo.KY;
    return Math.hypot(dx, dy) < 0.5 ? this.head : (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360;
  },

  /* ----- control ----- */
  start(route, me) {
    cancelAnimationFrame(this.raf);
    Object.assign(this, { route, along: 0, v: 0, vd: 0, fix: null, free: false, offFixes: 0, _i: 0, cam: null, last: 0, drawn: 0, told: 0 });
    const base = this.at(0);
    this.pos = me ? [me.lon, me.lat] : base;
    this.off = [this.pos[0] - base[0], this.pos[1] - base[1]];
    this.head = this.dir(0, 0, 15) ?? 0;
    S.marker.setLngLat(this.pos).setRotation(this.head);
    if (!S.marker._map) S.marker.addTo(S.map);
    this.raf = requestAnimationFrame((t) => this.frame(t));
  },
  stop() {
    cancelAnimationFrame(this.raf);
    this.raf = 0; this.route = null; this.cam = null;
  },
  // a new route after a wrong turn: slide over to it instead of jumping
  setRoute(route) {
    this.route = route; this._i = 0; this.along = 0; this.free = false; this.offFixes = 0; this.fix = null;
    this._rebase();
  },
  _rebase() {
    const b = this.base(performance.now());
    if (this.pos) this.off = [this.pos[0] - b[0], this.pos[1] - b[1]];
  },
  // called for every GPS fix, after the navigator has placed it on the route
  onFix(fix, nav) {
    const t = performance.now(), prev = this.fix;
    const dt = prev ? (t - prev.t) / 1000 : 0;
    const measured = dt > 0.2 && dt < 4 ? Math.max(0, (nav.along - prev.along) / dt) : null;
    const v = fix.sim ? measured ?? 28 : fix.speed != null && fix.speed >= 0 ? fix.speed : measured ?? 0;
    this.v = v < 0.5 || nav.arrived ? 0 : v;
    this.fix = { lat: fix.lat, lon: fix.lon, heading: fix.heading, along: nav.along, t };
    // two fixes in a row beside the road: show where we really are
    this.offFixes = nav.lastDist > nav.lastTol ? this.offFixes + 1 : 0;
    const free = this.offFixes >= 2;
    if (free !== this.free) { this.free = free; if (!free) this.along = nav.along; this._rebase(); }
    if (!free && Math.abs(nav.along - this.along) > 120) { this.along = nav.along; this._rebase(); }
  },
  // where the arrow belongs right now, before smoothing leftovers
  base(t) {
    if (!this.free || !this.fix) return this.at(this.along);
    const age = Math.min(this.HOLD, (t - this.fix.t) / 1000), h = (this.fix.heading ?? this.head ?? 0) * Math.PI / 180;
    return [this.fix.lon + Math.sin(h) * this.v * age / Geo.KX, this.fix.lat + Math.cos(h) * this.v * age / Geo.KY];
  },

  /* ----- every frame ----- */
  frame(t) {
    if (!this.route) return;
    this.raf = requestAnimationFrame((n) => this.frame(n));
    const gap = this.last ? (t - this.last) / 1000 : 0.016;
    this.last = t;
    const dt = Math.min(0.1, gap);
    const near = (tau) => 1 - Math.exp(-dt / tau); // how much of the remaining difference to close this frame

    if (this.fix && !this.free) {
      const age = (performance.now() - this.fix.t) / 1000;
      const v = age < this.HOLD ? this.v : 0; // no GPS for a while (tunnel): coast to a stop
      const target = Math.min(this.route.total, this.fix.along + this.v * Math.min(age, this.HOLD));
      const err = target - this.along;
      if (gap > 1.5) { this.along = target; this.vd = v; } // back from another app
      else {
        // steer the drawn speed, not the position: small errors are absorbed without a visible lurch
        // when stopped, a few metres too far is fine: cars don't roll backwards
        const wish = v > 0 ? Math.max(v * 0.25, v + Math.min(12, err * 0.9)) : err < 0 && err > -15 ? 0 : err * 0.9;
        this.vd += (wish - this.vd) * near(0.3);
        this.along = Math.max(0, Math.min(this.route.total, this.along + this.vd * dt));
      }
    }
    const b = this.base(performance.now()), k = Math.exp(-dt / 0.35);
    this.off = [this.off[0] * k, this.off[1] * k];
    const pos = [b[0] + this.off[0], b[1] + this.off[1]];
    const want = this.free ? this.fix.heading ?? this.head : this.dir(this.along, 3, 9);
    const head = this.head + Geo.turn(this.head, want ?? this.head) * near(0.16);

    const still = this.pos && Math.hypot((pos[0] - this.pos[0]) * Geo.KX, (pos[1] - this.pos[1]) * Geo.KY) < 0.004 && Math.abs(head - this.head) < 0.02;
    this.pos = pos; this.head = head;
    if (!still) { S.marker.setLngLat(pos); S.marker.setRotation(head); }
    this.camera(near, still);
    this.trimmings(t);
  },

  camera(near, still) {
    const map = S.map;
    if (!S.follow || this.touching) { this.cam = null; return; }
    if (!this.cam) { // take over gently from wherever the map is now
      const c = map.getCenter(), p = map.getPadding();
      this.cam = { off: [c.lng - this.pos[0], c.lat - this.pos[1]], bearing: map.getBearing(), zoom: map.getZoom(), pitch: map.getPitch(), top: p.top, bottom: p.bottom, settled: false };
    }
    const c = this.cam;
    const kmh = this.v * 3.6, toTurn = S.navU ? S.navU.step.at - this.along : 1e9;
    let zoom = kmh > 75 ? 15.7 : kmh > 45 ? 16.3 : 16.9;
    if (toTurn < 220) zoom = Math.min(17.4, zoom + 0.55); // lean in for the turn
    const bearing = this.free ? this.head : this.dir(this.along, 2, Math.max(18, Math.min(45, this.v * 1.6))) ?? this.head;
    const turn = Geo.turn(c.bearing, bearing);
    const top = Math.round(innerHeight * 0.44), bottom = $("sheet").offsetHeight + 10;
    if (still && c.settled && Math.abs(turn) < 0.05 && Math.abs(zoom - c.zoom) < 0.002) return; // parked: let the phone rest
    const m = near(0.42);
    c.off = [c.off[0] * (1 - m), c.off[1] * (1 - m)];
    c.bearing += turn * near(0.5);
    c.zoom += (zoom - c.zoom) * near(0.75);
    c.pitch += (56 - c.pitch) * m;
    c.top += (top - c.top) * m; c.bottom += (bottom - c.bottom) * m;
    c.settled = Math.abs(56 - c.pitch) < 0.1 && Math.abs(top - c.top) < 0.5;
    map.jumpTo({ center: [this.pos[0] + c.off[0], this.pos[1] + c.off[1]], bearing: c.bearing, zoom: c.zoom, pitch: c.pitch, padding: { top: c.top, bottom: c.bottom, left: 0, right: 0 } });
  },

  // the grey "already driven" line and the live countdown don't need every frame
  trimmings(t) {
    if (t - this.drawn > 300) {
      this.drawn = t;
      const from = S.follow ? Math.max(0, this.along - 800) : 0;
      drawPassed(this.free || this.along < 1 ? null : this.slice(from, this.along));
      drawGlow(this.slice(this.along, Math.min(this.route.cum[this.route.roadEnd], this.along + 1500)));
    }
    if (t - this.told > 200) { this.told = t; tickBanner(this.along); }
  },
  slice(a, b) {
    const { cum, coords } = this.route, keep = this._i, out = [this.at(a)];
    for (let i = this._i + 1; i < cum.length && cum[i] < b; i++) out.push(coords[i]);
    out.push(this.at(b));
    this._i = keep;
    return out;
  },

  /* ----- the blue dot when not driving ----- */
  dot(fix) {
    const to = [fix.lon, fix.lat], from = S.marker._map ? S.marker.getLngLat().toArray() : null;
    cancelAnimationFrame(this.raf);
    if (!from || Geo.dist(from[1], from[0], to[1], to[0]) > 300) { S.marker.setLngLat(to); if (!from) S.marker.addTo(S.map); return; }
    const t0 = performance.now();
    const step = (t) => {
      const f = Math.max(0, Math.min(1, (t - t0) / 900));
      S.marker.setLngLat([from[0] + f * (to[0] - from[0]), from[1] + f * (to[1] - from[1])]);
      if (f < 1) this.raf = requestAnimationFrame(step);
    };
    this.raf = requestAnimationFrame(step);
  },
};
