export class MatchDO {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.sessions = new Map();
    this.httpViewers = new Map(); // id -> live heartbeat
    this.viewerLog = new Map(); // session history (persisted to DO storage)
    this.viewerDayKey = ''; // YYYY-MM-DD for daily total
    this._saveTimer = null;
    this.matchId = "current";
    this.ready = this.state.blockConcurrencyWhile(() => this.loadPersistedState());
    this.live = {
      ts: 0,
      runs: 0,
      wickets: 0,
      balls: 0,
      overs: "0.0",
      innings: 1,
      score: { runs: 0, wickets: 0, overs: "0.0", innings: 1 },
      target: null,
      maxOvers: 8,
      lastEvent: null,
      thisOver: { balls: [] },
      chase: null,
      viewers: [],
      chat: [],
      floats: [],
      goldCoins: {},
      matchEnded: false,
      teamA: null,
      teamB: null,
      strikerName: "",
      nonStrikerName: "",
      bowlerName: "",
      strikerRuns: 0,
      strikerBalls: 0,
      bowlerRuns: 0,
      bowlerBalls: 0,
      commentary: [],
      statusText: "",
      matchDesc: "",
      predictions: [],
      micLive: false,
      micName: "",
    };
    this.micBroadcaster = null; // ws of scorer with mic
  }

  async fetch(request) {
    try { await this.ready; } catch (_) {}
    const url = new URL(request.url);
    this.matchId = String(url.searchParams.get("match") || this.matchId || "current").slice(0, 120);

    if (request.headers.get("Upgrade") === "websocket") {
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      server.accept();

      let name = (url.searchParams.get("name") || "").trim() || "Viewer";
      const role = url.searchParams.get("role") || "viewer";
      const uid = String(url.searchParams.get("uid") || "").trim().slice(0, 64);
      // Assign Fan-1, Fan-2… when no real name/initials
      if (!name || /^fan([-_\s]?\d+)?$/i.test(name) || name === "Fan") name = "Viewer";
      const joinedAt = Date.now();
      this.sessions.set(server, { name, role, uid, joinedAt });
      // Register the stable browser identity before broadcasting presence. Without
      // this, collectViewers() creates a temporary ws:name:time row, then the first
      // heartbeat creates a second row under the real uid.
      if (role === "viewer" && uid) this.touchViewer(uid, name, this.matchId, joinedAt, "");
      this.broadcastPresence();

      const initialPayload = this.publicPayload();
      const initialHistory = this.historyPayload();
      initialPayload.viewerHistory = initialHistory.list.slice(0, 100);
      initialPayload.todayTotal = initialHistory.todayTotal;
      server.send(JSON.stringify({ type: "full", data: initialPayload }));

      server.addEventListener("message", async (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          await this.handleMessage(server, msg);
        } catch (_) {}
      });

      server.addEventListener("close", () => {
        if (this.micBroadcaster === server) {
          this.micBroadcaster = null;
          this.live.micLive = false;
          this.live.micName = "";
          this.broadcast({ type: "mic", data: { live: false } });
        }
        const closedSession = this.sessions.get(server);
        if (closedSession && (closedSession.role === "viewer" || !closedSession.role) && closedSession.uid) {
          const rec = this.viewerLog.get(closedSession.uid);
          if (rec) {
            const now = Date.now();
            rec.online = false;
            rec.leftAt = now;
            rec.lastSeen = now;
            rec.activity = "left";
            rec.activities = rec.activities || [];
            rec.activities.push({ type: "leave", text: "Left live match", ts: now });
            if (rec.activities.length > 80) rec.activities = rec.activities.slice(-80);
            if (rec.sessions && rec.sessions.length) {
              const last = rec.sessions[rec.sessions.length - 1];
              if (last && !last.leftAt) last.leftAt = now;
            }
            this.viewerLog.set(closedSession.uid, rec);
            this.httpViewers.delete(closedSession.uid);
            this.scheduleSaveViewerLog();
          }
        }
        this.sessions.delete(server);
        this.broadcastPresence();
      });

      return new Response(null, { status: 101, webSocket: client });
    }

    const cors = {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
    };

    if (
      (url.pathname === "/api/live" || url.pathname === "/api/update") &&
      request.method === "POST"
    ) {
      try {
        const body = await request.json();
        await this.applyUpdate(body && body.data ? body.data : body);
        return new Response(JSON.stringify({ ok: true, ts: this.live.ts }), {
          headers: cors,
        });
      } catch (e) {
        return new Response(JSON.stringify({ ok: false, error: String(e) }), {
          status: 400,
          headers: cors,
        });
      }
    }

    if (
      (url.pathname === "/api/live-public" || url.pathname === "/api/live") &&
      request.method === "GET"
    ) {
      const __pub = this.publicPayload();
      // Flat + nested so older/newer viewers both see runs/team names at top-level
      return new Response(
        JSON.stringify(Object.assign({ ok: true, data: __pub, updatedAt: this.live.ts }, __pub)),
        { headers: cors }
      );
    }

    if (url.pathname === "/presence" && request.method === "POST") {
      try {
        const body = await request.json().catch(() => ({}));
        const id = String((body && (body.id || body.uid)) || "").slice(0, 64);
        const name = String((body && body.name) || "Fan").slice(0, 40);
        const matchId = String((body && (body.match || body.liveMatchId || body.matchId)) || "current").slice(0, 80);
        const tab = body && body.tab ? String(body.tab).slice(0, 24) : "";
        const now = Date.now();
        this.touchViewer(id, name, matchId, now, tab);
        this.expireHttpViewers(now);
        const viewers = this.collectViewers();
        const hist = this.historyPayload();
        return new Response(
          JSON.stringify({
            ok: true,
            viewers,
            count: viewers.filter((v) => v.online).length,
            watching: viewers.filter((v) => v.online).length,
            history: hist.list,
            todayTotal: hist.todayTotal,
            floats: (this.live.floats || []).slice(-15),
          }),
          { headers: cors }
        );
      } catch (_) {
        return new Response(JSON.stringify({ ok: true, viewers: [], count: 0, history: [], todayTotal: 0 }), {
          headers: cors,
        });
      }
    }

    if (url.pathname === "/viewers-history" && request.method === "GET") {
      const hist = this.historyPayload();
      return new Response(JSON.stringify({ ok: true, ...hist }), { headers: cors });
    }

    if ((url.pathname === "/viewer-activity" || url.pathname === "/api/viewer-activity") && request.method === "POST") {
      try {
        const body = await request.json().catch(() => ({}));
        const id = String((body && (body.id || body.uid)) || "").slice(0, 64);
        const name = String((body && body.name) || "Fan").slice(0, 40);
        const matchId = String((body && (body.match || body.liveMatchId)) || "current").slice(0, 80);
        const now = Date.now();
        if (id) {
          this.touchViewer(id, name, matchId, now, body.tab || "");
          const rec = this.viewerLog.get(id);
          if (rec) {
            rec.activities = rec.activities || [];
            const act = {
              type: String(body.type || "event").slice(0, 24),
              text: String(body.text || body.emoji || body.tab || "").slice(0, 200),
              emoji: body.emoji ? String(body.emoji).slice(0, 16) : "",
              tab: body.tab ? String(body.tab).slice(0, 24) : "",
              ts: now,
            };
            rec.activities.push(act);
            if (rec.activities.length > 80) rec.activities = rec.activities.slice(-80);
            if (body.tab) {
              rec.tabs = rec.tabs || {};
              rec.tabs[String(body.tab).slice(0, 24)] = (rec.tabs[String(body.tab).slice(0, 24)] || 0) + 1;
            }
            this.viewerLog.set(id, rec);
            this.scheduleSaveViewerLog();
          }
        }
        this.broadcastPresence();
        const hist = this.historyPayload();
        const viewers = this.collectViewers();
        return new Response(JSON.stringify({
          ok: true,
          viewers,
          count: viewers.filter((v) => v.online).length,
          history: hist.list.slice(0, 100),
          todayTotal: hist.todayTotal,
        }), { headers: cors });
      } catch (_) {
        return new Response(JSON.stringify({ ok: false }), { status: 400, headers: cors });
      }
    }

    if (url.pathname === "/fans" && request.method === "GET") {
      const hist = this.historyPayload();
      const fans = hist.list.map((v) => ({
        id: v.id || v.name,
        name: v.name || "Viewer",
        points: v.coins != null ? v.coins : 10,
        correct: 0,
        online: !!v.online,
        joinedAt: v.joinedAt,
        leftAt: v.leftAt,
        matches: v.matches || [],
      }));
      return new Response(JSON.stringify({ ok: true, fans, list: fans, todayTotal: hist.todayTotal }), {
        headers: cors,
      });
    }

    if (url.pathname === "/chat") {
      if (request.method === "GET") {
        return new Response(
          JSON.stringify({ ok: true, messages: (this.live.chat || []).slice(-40) }),
          { headers: cors }
        );
      }
      if (request.method === "POST") {
        try {
          const body = await request.json();
          const entry = {
            name: body.name || "Viewer",
            text: String(body.text || body.message || "").slice(0, 300),
            ts: Date.now(),
          };
          if (entry.text) {
            this.live.chat = this.live.chat || [];
            this.live.chat.push(entry);
            if (this.live.chat.length > 100) this.live.chat.shift();
            this.broadcast({ type: "chat", data: this.live.chat.slice(-20) });
          }
          return new Response(JSON.stringify({ ok: true }), { headers: cors });
        } catch (_) {
          return new Response(JSON.stringify({ ok: false }), { status: 400, headers: cors });
        }
      }
    }

    if (url.pathname === "/floats") {
      if (request.method === "GET") {
        return new Response(
          JSON.stringify({ ok: true, floats: (this.live.floats || []).slice(-30) }),
          { headers: cors }
        );
      }
      if (request.method === "POST") {
        try {
          const body = await request.json();
          const entry = {
            emoji: body.emoji || body.text || "👏",
            name: body.name || "Fan",
            ts: Date.now(),
          };
          this.live.floats = this.live.floats || [];
          this.live.floats.push(entry);
          if (this.live.floats.length > 50) this.live.floats.shift();
          this.broadcast({ type: "float", data: entry });
          return new Response(JSON.stringify({ ok: true }), { headers: cors });
        } catch (_) {
          return new Response(JSON.stringify({ ok: false }), { status: 400, headers: cors });
        }
      }
    }

    if (url.pathname === "/predictions") {
      if (!this.live.predictions) this.live.predictions = [];
      if (request.method === "GET") {
        return new Response(
          JSON.stringify({ ok: true, predictions: this.live.predictions.slice(-40) }),
          { headers: cors }
        );
      }
      if (request.method === "POST") {
        try {
          const body = await request.json();
          this.live.predictions.push({
            id: body.id || "",
            name: body.name || "Fan",
            pred: body.pred || "",
            over_total: body.over_total || "",
            ts: Date.now(),
          });
          if (this.live.predictions.length > 80) this.live.predictions.shift();
          return new Response(
            JSON.stringify({ ok: true, predictions: this.live.predictions.slice(-40) }),
            { headers: cors }
          );
        } catch (_) {
          return new Response(JSON.stringify({ ok: false }), { status: 400, headers: cors });
        }
      }
    }

    if (url.pathname === "/admin/reset-viewers" && request.method === "POST") {
      try {
        const body = await request.json().catch(() => ({}));
        // accept any admin key style used elsewhere
        this.viewerLog = new Map();
        this.httpViewers = new Map();
        this.live.viewers = [];
        try { await this.state.storage.delete('viewerLog'); } catch (_) {}
        try { await this.state.storage.delete('viewerDayKey'); } catch (_) {}
        return new Response(JSON.stringify({ ok: true }), { headers: cors });
      } catch (_) {
        return new Response(JSON.stringify({ ok: false }), { status: 400, headers: cors });
      }
    }

    if (url.pathname.startsWith("/admin/")) {
      return new Response(JSON.stringify({ ok: true }), { headers: cors });
    }


    // ---- Platform config (ads + short links) when DO name is __platform_config ----
    if (url.pathname === "/ads-get" || url.pathname.endsWith("/ads-get")) {
      const all = url.searchParams.get("all") === "1";
      const ads = (await this.state.storage.get("ads")) || { banners: [], updatedAt: 0 };
      let banners = Array.isArray(ads.banners) ? ads.banners : [];
      if (!all) {
        const now = Date.now();
        banners = banners.filter((b) => b && b.enabled !== false && (!b.until || b.until > now));
      }
      return new Response(JSON.stringify({ ok: true, banners, updatedAt: ads.updatedAt || 0 }), {
        headers: cors,
      });
    }
    if (url.pathname === "/ads-set" || url.pathname.endsWith("/ads-set")) {
      try {
        const body = await request.json().catch(() => ({}));
        let banners = Array.isArray(body.banners) ? body.banners : body.banner ? [body.banner] : [];
        banners = banners.slice(0, 10).map((b, i) => ({
          id: String(b.id || "ad" + (i + 1)).slice(0, 32),
          enabled: b.enabled !== false,
          text: String(b.text || "").slice(0, 200),
          imageUrl: String(b.imageUrl || b.image || "").slice(0, 500),
          linkUrl: String(b.linkUrl || b.href || "").slice(0, 500),
          position: ["top", "bottom", "inline"].includes(b.position) ? b.position : "top",
          until: b.until ? Number(b.until) : null,
        }));
        const payload = { banners, updatedAt: Date.now() };
        await this.state.storage.put("ads", payload);
        return new Response(JSON.stringify({ ok: true, ...payload }), { headers: cors });
      } catch (e) {
        return new Response(JSON.stringify({ ok: false, error: String(e) }), { status: 400, headers: cors });
      }
    }
    if (url.pathname === "/short-set" || url.pathname.endsWith("/short-set")) {
      try {
        const body = await request.json().catch(() => ({}));
        const code = String(body.code || "").slice(0, 12);
        if (!code) return new Response(JSON.stringify({ ok: false }), { status: 400, headers: cors });
        const map = (await this.state.storage.get("shortMap")) || {};
        map[code] = {
          matchId: String(body.matchId || "default").slice(0, 80),
          title: String(body.title || "").slice(0, 120),
          teamA: String(body.teamA || "").slice(0, 40),
          teamB: String(body.teamB || "").slice(0, 40),
          desc: String(body.desc || body.description || "").slice(0, 220),
          imageUrl: String(body.imageUrl || body.image || "").slice(0, 500),
          ts: Date.now(),
        };
        // prune oldest if huge
        const keys = Object.keys(map);
        if (keys.length > 2000) {
          keys.sort((a, b) => (map[a].ts || 0) - (map[b].ts || 0));
          for (let i = 0; i < keys.length - 1500; i++) delete map[keys[i]];
        }
        await this.state.storage.put("shortMap", map);
        return new Response(JSON.stringify({ ok: true, code }), { headers: cors });
      } catch (e) {
        return new Response(JSON.stringify({ ok: false, error: String(e) }), { status: 400, headers: cors });
      }
    }
    if (url.pathname === "/short-get" || url.pathname.endsWith("/short-get")) {
      const code = url.searchParams.get("code") || "";
      const map = (await this.state.storage.get("shortMap")) || {};
      const rec = map[code];
      if (!rec) return new Response(JSON.stringify({ ok: false }), { headers: cors });
      return new Response(JSON.stringify({ ok: true, ...rec }), { headers: cors });
    }

    return new Response("Not found", { status: 404 });
  }


  dayKey(ts) {
    try {
      const d = new Date(ts || Date.now());
      return d.getUTCFullYear() + "-" + String(d.getUTCMonth() + 1).padStart(2, "0") + "-" + String(d.getUTCDate()).padStart(2, "0");
    } catch (_) {
      return "unknown";
    }
  }

  touchViewer(id, name, matchId, now, tab) {
    if (!id) return;
    now = now || Date.now();
    matchId = matchId || "current";
    const day = this.dayKey(now);
    this.viewerDayKey = day;

    let rec = this.viewerLog.get(id);
    if (!rec) {
      rec = {
        id,
        name: name || "Viewer",
        firstSeen: now,
        joinedAt: now,
        lastSeen: now,
        leftAt: null,
        online: true,
        coins: 10,
        matches: [matchId],
        sessions: [{ joinedAt: now, leftAt: null, matchId }],
        activities: [],
        tabs: {},
        dayKey: day,
      };
    } else {
      const wasOffline = !rec.online;
      rec.name = name || rec.name || "Viewer";
      rec.dayKey = day;
      rec.lastSeen = now;
      rec.online = true;
      rec.leftAt = null;
      if (wasOffline) {
        rec.joinedAt = now;
        rec.sessions = rec.sessions || [];
        rec.sessions.push({ joinedAt: now, leftAt: null, matchId });
        if (rec.sessions.length > 20) rec.sessions = rec.sessions.slice(-20);
      }
      rec.matches = rec.matches || [];
      if (matchId && rec.matches.indexOf(matchId) < 0) {
        rec.matches.push(matchId);
        if (rec.matches.length > 30) rec.matches = rec.matches.slice(-30);
      }
      if (rec.sessions && rec.sessions.length) {
        const last = rec.sessions[rec.sessions.length - 1];
        if (last && !last.leftAt) last.matchId = matchId || last.matchId;
      }
    }
    if (tab) {
      rec.tabs = rec.tabs || {};
      const tk = String(tab).slice(0, 24);
      rec.tabs[tk] = (rec.tabs[tk] || 0) + 1;
    }
    this.viewerLog.set(id, rec);
    this.httpViewers.set(id, {
      id,
      name: rec.name,
      joinedAt: rec.joinedAt,
      lastSeen: now,
      coins: rec.coins != null ? rec.coins : 10,
      online: true,
    });
    this.scheduleSaveViewerLog();
  }

  expireHttpViewers(now) {
    now = now || Date.now();
    for (const [k, v] of [...this.httpViewers.entries()]) {
      if (now - (v.lastSeen || 0) > 90000) {
        this.httpViewers.delete(k);
        const rec = this.viewerLog.get(k);
        if (rec && rec.online) {
          rec.online = false;
          rec.leftAt = v.lastSeen || now;
          if (rec.sessions && rec.sessions.length) {
            const last = rec.sessions[rec.sessions.length - 1];
            if (last && !last.leftAt) last.leftAt = rec.leftAt;
          }
          this.viewerLog.set(k, rec);
        }
      }
    }
    for (const [k, rec] of [...this.viewerLog.entries()]) {
      if (rec.online && now - (rec.lastSeen || 0) > 90000) {
        rec.online = false;
        rec.leftAt = rec.lastSeen || now;
        if (rec.sessions && rec.sessions.length) {
          const last = rec.sessions[rec.sessions.length - 1];
          if (last && !last.leftAt) last.leftAt = rec.leftAt;
        }
        this.viewerLog.set(k, rec);
      }
    }
  }

  historyPayload() {
    this.expireHttpViewers(Date.now());
    const day = this.dayKey(Date.now());
    const list = [...this.viewerLog.values()]
      .map((v) => ({
        id: v.id,
        name: v.name || "Fan",
        online: !!v.online,
        firstSeen: v.firstSeen,
        joinedAt: v.joinedAt,
        lastSeen: v.lastSeen,
        leftAt: v.leftAt,
        coins: v.coins != null ? v.coins : 10,
        matches: v.matches || [],
        sessions: (v.sessions || []).slice(-8),
        activities: (v.activities || []).slice(-40),
        tabs: v.tabs || {},
        dayKey: v.dayKey,
      }))
      .sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0));
    const todayTotal = list.filter((v) => {
      const dk = v.dayKey || this.dayKey(v.firstSeen || v.joinedAt);
      return dk === day;
    }).length;
    return { list, todayTotal, day };
  }

  collectViewers() {
    this.expireHttpViewers(Date.now());
    const now = Date.now();
    // Merge WS sessions as online into log snapshot
    try {
      const onlineIds = new Set();
      for (const s of this.sessions.values()) {
        if (s.role && s.role !== "viewer") continue;
        if (s.lastPing && now - s.lastPing > 90000) continue;
        const id = s.uid || ("ws:" + (s.name || "Viewer") + ":" + (s.joinedAt || 0));
        onlineIds.add(id);
        const prev = this.viewerLog.get(id) || {};
        this.viewerLog.set(id, Object.assign({}, prev, {
          id, name: s.name || prev.name || "Fan",
          joinedAt: prev.joinedAt || s.joinedAt || now,
          lastSeen: now, online: true, leftAt: null,
          activity: prev.activity || "watching",
        }));
      }
      // Mark others offline (keep history)
      for (const [id, prev] of this.viewerLog.entries()) {
        if (onlineIds.has(id)) continue;
        if (prev && prev.online) {
          this.viewerLog.set(id, Object.assign({}, prev, {
            online: false,
            leftAt: prev.leftAt || now,
            lastSeen: prev.lastSeen || now,
            activity: prev.activity && prev.activity !== "watching" ? prev.activity : "left",
          }));
        }
      }
    } catch (_) {}
    if (this.viewerLog && this.viewerLog.size) {
      return [...this.viewerLog.values()].map((v) => ({
        id: v.id,
        name: v.name || "Fan",
        joinedAt: v.joinedAt || v.firstSeen || now,
        lastSeen: v.lastSeen,
        leftAt: v.leftAt,
        online: !!v.online,
        activity: v.activity || v.lastAction || (v.online ? "watching" : "left"),
        coins: v.coins != null ? v.coins : 10,
        matches: v.matches || [],
      }));
    }
    const map = new Map();
    for (const s of this.sessions.values()) {
      if (s.role !== "viewer") continue;
      const id = "ws:" + (s.name || "Fan") + ":" + (s.joinedAt || 0);
      map.set(id, { id, name: s.name || "Fan", joinedAt: s.joinedAt || now, online: true, coins: 10 });
    }
    for (const [k, v] of this.httpViewers) {
      if (now - (v.lastSeen || 0) > 90000) continue;
      map.set(v.id || k, {
        id: v.id || k,
        name: v.name || "Fan",
        joinedAt: v.joinedAt || now,
        online: true,
        coins: v.coins != null ? v.coins : 10,
      });
    }
    return [...map.values()];
  }

  publicPayload() {
    const L = this.live || {};
    // Return full scorer payload so viewer gets BOTH team scores, CRR, target, etc.
    // (Previously stripped firstInningsScore / battingSide / crr → "Yet to bat" + CRR 0.00)
    const out = Object.assign({}, L);
    // Live viewer count = active WS viewers + recent HTTP heartbeats (not offline log)
    try {
      this.expireHttpViewers(Date.now());
      // Count unique viewer identities only; scorer/admin sockets never count as viewers.
      const seen = new Set();
      const now = Date.now();
      for (const s of this.sessions.values()) {
        if (s.role !== "viewer") continue;
        if (s.lastPing && now - s.lastPing > 90000) continue;
        const key = String(s.uid || ("name:" + (s.name || "").trim().toLowerCase()));
        if (key !== "name:") seen.add(key);
      }
      for (const [hid, v] of this.httpViewers.entries()) {
        const last = v && (v.lastSeen || v.ts);
        if (!last || now - last >= 90000) continue;
        const key = String(v.id || hid);
        if (key) seen.add(key);
      }
      const n = seen.size;
      out.viewerCount = n;
      out.watching = n;
      out.viewersOnline = n;
    } catch (_) {
      out.viewerCount = 0;
      out.watching = 0;
      out.viewersOnline = 0;
    }
    out.ts = L.ts || Date.now();
    out.runs = L.runs != null ? L.runs : (L.score && L.score.runs) || 0;
    out.wickets = L.wickets != null ? L.wickets : (L.score && L.score.wickets) || 0;
    out.balls = L.balls != null ? L.balls : 0;
    out.overs = L.overs || (L.score && L.score.overs) || "0.0";
    out.innings = L.innings != null ? L.innings : (L.score && L.score.innings) || 1;
    out.matchEnded = !!L.matchEnded;
    out.micLive = !!L.micLive;
    out.micName = L.micName || "";
    out.commentary = Array.isArray(L.commentary) ? L.commentary.slice(0, 250) : [];
    out.floats = Array.isArray(L.floats) ? L.floats.slice(-10) : [];
    // Aliases
    if (out.targetScore == null && L.target != null) out.targetScore = L.target;
    if (out.target == null && L.targetScore != null) out.target = L.targetScore;
    if (out.maxOvers == null) out.maxOvers = L.maxOvers || 8;
    if (!out.thisOver) out.thisOver = { balls: [] };
    // Client-side CRR if missing
    if (out.crr == null && out.balls > 0) {
      out.crr = Math.round((out.runs / (out.balls / 6)) * 100) / 100;
    }
    return out;
  }

  async handleMessage(ws, msg) {
    const session = this.sessions.get(ws);
    if (!session) return;

    switch (msg.type) {
      case "ping":
      case "heartbeat":
      case "viewer": {
        // WebSocket heartbeat updates durable viewer history without an HTTP request.
        const name = String((msg && msg.name) || session.name || "Fan").slice(0, 40);
        const id = String((msg && (msg.id || msg.uid)) || "").slice(0, 64);
        const now = Date.now();
        const matchId = String(msg.match || this.matchId || "current").slice(0, 80);
        session.name = name;
        session.lastPing = now;
        if (id) session.uid = id;
        if (session.role === "viewer" || !session.role) {
          const key = id || ("ws:" + name + ":" + (session.joinedAt || now));
          const existed = this.viewerLog.has(key);
          this.touchViewer(key, name, matchId, now, "");
          const rec = this.viewerLog.get(key);
          if (rec) {
            rec.activity = "watching";
            if (!existed) {
              rec.activities = rec.activities || [];
              rec.activities.push({ type: "join", text: "Joined live match", tab: msg.tab || "live", ts: now });
              this.viewerLog.set(key, rec);
              this.scheduleSaveViewerLog();
            }
          }
          this.httpViewers.set(key, { id: key, name, lastSeen: now, ts: now, via: "ws", online: true });
          this.broadcastPresence();
        }
        try { ws.send(JSON.stringify({ type: "pong", ts: now })); } catch (_) {}
        break;
      }
      case "activity": {
        if (session.role === "viewer" || !session.role) {
          const id = String(session.uid || msg.id || msg.uid || "").slice(0, 64);
          if (id) {
            const now = Date.now();
            this.touchViewer(id, session.name || msg.name || "Viewer", String(msg.match || this.matchId || "current").slice(0, 80), now, "");
            const rec = this.viewerLog.get(id);
            if (rec) {
              rec.activities = rec.activities || [];
              rec.activities.push({ type: String(msg.activityType || "activity").slice(0, 24), text: String(msg.text || msg.tab || "Viewed live page").slice(0, 120), tab: String(msg.tab || "").slice(0, 24), ts: now });
              if (rec.activities.length > 80) rec.activities = rec.activities.slice(-80);
              rec.activity = String(msg.text || msg.tab || "watching").slice(0, 80);
              this.viewerLog.set(id, rec);
              this.scheduleSaveViewerLog();
            }
          }
        }
        break;
      }
      case "sync": {
        try {
          ws.send(JSON.stringify({ type: "full", data: this.publicPayload() }));
        } catch (_) {}
        break;
      }
      case "chat":
        this.live.chat = this.live.chat || [];
        this.live.chat.push({
          name: session.name,
          text: String(msg.text || "").slice(0, 300),
          ts: Date.now(),
        });
        if (this.live.chat.length > 100) this.live.chat.shift();
        this.broadcast({ type: "chat", data: this.live.chat.slice(-20) });
        break;

      case "float":
        this.live.floats = this.live.floats || [];
        this.live.floats.push({
          emoji: msg.emoji,
          name: session.name,
          ts: Date.now(),
        });
        if (this.live.floats.length > 50) this.live.floats.shift();
        this.broadcast({ type: "float", data: msg });
        break;

      case "score":
        if (session.role === "scorer") {
          await this.applyUpdate(msg.data || msg);
        }
        break;

      case "ping":
        try {
          ws.send(JSON.stringify({ type: "pong" }));
        } catch (_) {}
        break;

      // ---- Live mic commentary (WebRTC signaling relay) ----
      case "mic-start":
        // Accept from scorer role OR any client that claims start (single broadcaster)
        this.micBroadcaster = ws;
        session.role = session.role || "scorer";
        this.live.micLive = true;
        this.live.micName = session.name || msg.name || "Commentator";
        this.broadcast({ type: "mic", data: { live: true, name: this.live.micName } });
        break;

      case "mic-stop":
        if (this.micBroadcaster === ws || session.role === "scorer") {
          this.micBroadcaster = null;
          this.live.micLive = false;
          this.live.micName = "";
          this.broadcast({ type: "mic", data: { live: false } });
        }
        break;

      case "mic-join": {
        // Viewer wants to listen — notify broadcaster
        const joinId = String(msg.viewerId || session.name || "fan").slice(0, 64);
        session.viewerId = joinId;
        if (this.micBroadcaster && this.live.micLive) {
          try {
            this.micBroadcaster.send(JSON.stringify({
              type: "mic-join",
              viewerId: joinId,
              name: session.name || "Fan",
            }));
          } catch (_) {}
        } else {
          try { ws.send(JSON.stringify({ type: "mic", data: { live: false } })); } catch (_) {}
        }
        break;
      }

      case "webrtc-offer":
      case "webrtc-answer":
      case "webrtc-ice": {
        // Relay SDP / ICE to target peer by viewerId or to broadcaster
        const targetId = msg.targetId || msg.viewerId || "";
        const payload = {
          type: msg.type,
          viewerId: msg.viewerId || targetId,
          from: session.name,
          sdp: msg.sdp || null,
          candidate: msg.candidate || null,
        };
        if (msg.type === "webrtc-offer" || (msg.type === "webrtc-ice" && session.role === "scorer")) {
          // Scorer → specific viewer
          for (const [peer, sess] of this.sessions) {
            if (peer === ws) continue;
            if (String(sess.viewerId || "") === String(targetId) || String(sess.name) === String(targetId)) {
              try { peer.send(JSON.stringify(payload)); } catch (_) {}
            }
          }
        } else {
          // Viewer → broadcaster
          if (this.micBroadcaster) {
            try { this.micBroadcaster.send(JSON.stringify(payload)); } catch (_) {}
          }
        }
        break;
      }
    }
  }

  async applyUpdate(data) {
    if (!data || typeof data !== "object") return;

    Object.assign(this.live, data);
    if (data.micLive != null) this.live.micLive = !!data.micLive;
    if (data.micName != null) this.live.micName = String(data.micName || "");
    if (this.live.micLive) {
      try { this.broadcast({ type: "mic", data: { live: true, name: this.live.micName || "Commentator" } }); } catch (_) {}
    }
    if (data.score && typeof data.score === "object") {
      this.live.score = { ...this.live.score, ...data.score };
      if (data.score.runs != null) this.live.runs = data.score.runs;
      if (data.score.wickets != null) this.live.wickets = data.score.wickets;
      if (data.score.overs != null) this.live.overs = data.score.overs;
      if (data.score.innings != null) this.live.innings = data.score.innings;
    }
    if (data.runs != null) this.live.runs = data.runs;
    if (data.wickets != null) this.live.wickets = data.wickets;
    if (data.balls != null) this.live.balls = data.balls;
    if (data.overs != null) this.live.overs = data.overs;
    if (Array.isArray(data.thisOver)) {
      this.live.thisOver = { balls: data.thisOver };
    } else if (data.thisOver && typeof data.thisOver === "object") {
      this.live.thisOver = data.thisOver;
    }
    this.live.ts = Date.now();

    if (
      (this.live.innings === 2 || this.live.score?.innings === 2) &&
      this.live.target &&
      !this.live.matchEnded
    ) {
      const oversLeft = this.oversLeft();
      if (oversLeft <= 2) {
        const ballsLeft = Math.round(oversLeft * 6);
        const need = this.live.target - (this.live.runs || 0);
        this.live.chase = {
          need,
          balls: ballsLeft,
          overs: oversLeft.toFixed(1),
          urgent: oversLeft <= 1,
        };
      } else {
        this.live.chase = null;
      }
    }

    // Persist after chase/target fields have been derived, so a restored viewer
    // receives the same complete snapshot that is broadcast to connected viewers.
    try {
      await this.state.storage.put("livePayload", this.live);
    } catch (persistError) {
      console.error("Live payload persistence failed", this.matchId, persistError && persistError.message || persistError);
    }

    const payload = this.publicPayload();
    // Persist the full scorer payload so History can reopen the entire stats page.
    await this.saveMatchHistory(this.live);
    // Single push message for all WS viewers (push-only fanout)
    this.broadcast({ type: "full", data: payload, ts: payload.ts || this.live.ts });
  }

  async saveMatchHistory(payload) {
    if (!this.env.DB || !payload) return;
    const now = Date.now();
    const matchId = String(this.matchId || payload.matchId || "current").slice(0, 120);
    const teamA = String(payload.teamAName || payload.teamA || "").slice(0, 100);
    const teamB = String(payload.teamBName || payload.teamB || "").slice(0, 100);
    const matchName = String(payload.matchDesc || payload.matchName || (teamA + (teamA && teamB ? " vs " : "") + teamB) || matchId).slice(0, 180);
    const ended = !!(payload.matchEnded || payload.status === "completed" || payload.status === "finished");
    const startedAt = Number(payload.matchStartTime || payload.startedAt || payload.createdAt || now);
    const completedAt = ended ? Number(payload.completedAt || payload.endedAt || now) : null;
    const snapshot = JSON.stringify(Object.assign({}, payload, { matchId, historySavedAt: now, historyVersion: 1 }));
    try {
      await this.env.DB.prepare(
      "INSERT INTO match_history (match_id, team_a, team_b, match_name, status, result, started_at, updated_at, completed_at, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(match_id) DO UPDATE SET team_a=excluded.team_a, team_b=excluded.team_b, match_name=excluded.match_name, status=excluded.status, result=excluded.result, started_at=COALESCE(match_history.started_at, excluded.started_at), updated_at=excluded.updated_at, completed_at=COALESCE(excluded.completed_at, match_history.completed_at), payload_json=excluded.payload_json"
    ).bind(matchId, teamA, teamB, matchName, ended ? "completed" : "live",
      String(payload.matchResult || payload.result || "").slice(0, 300),
      startedAt, now, completedAt, snapshot).run();
    } catch (e) {
      console.error("D1 match history save failed", matchId, e && e.message || e);
    }
  }

  oversLeft() {
    const max = this.live.maxOvers || 8;
    const [o, b] = String(this.live.overs || "0.0").split(".").map(Number);
    return max - (o + (b || 0) / 6);
  }

  broadcast(msg) {
    const payload = JSON.stringify(msg);
    for (const [ws] of this.sessions) {
      try {
        ws.send(payload);
      } catch (_) {
        this.sessions.delete(ws);
      }
    }
  }

  broadcastPresence() {
    const viewers = this.collectViewers();
    this.live.viewers = viewers;

    // One authoritative online count for both the /live viewer page and scorer
    // scoreboard. Count unique IDs, not rows/names, and only active identities.
    const now = Date.now();
    this.expireHttpViewers(now);
    const onlineIds = new Set();
    for (const s of this.sessions.values()) {
      if (s.role !== "viewer") continue;
      if (s.lastPing && now - s.lastPing > 90000) continue;
      const id = String(s.uid || ("name:" + (s.name || "").trim().toLowerCase()));
      if (id !== "name:") onlineIds.add(id);
    }
    for (const [id, v] of this.httpViewers.entries()) {
      const last = v && (v.lastSeen || v.ts);
      if (!last || now - last >= 90000) continue;
      onlineIds.add(String((v && v.id) || id));
    }
    const count = onlineIds.size;

    // Send the durable activity history as well as the live rows. The viewer tab
    // needs both: collectViewers() is intentionally a compact online-presence list.
    const hist = this.historyPayload();
    this.broadcast({
      type: "presence",
      data: viewers,
      history: hist.list.slice(0, 100),
      todayTotal: hist.todayTotal,
      count,
      viewerCount: count,
      viewersOnline: count,
      watching: count,
    });

    // Scorer scoreboard listens to full match snapshots. Push a fresh snapshot
    // on join/leave/heartbeat so its LIVE count updates without waiting for a ball.
    const payload = this.publicPayload();
    payload.viewerHistory = hist.list.slice(0, 100);
    payload.todayTotal = hist.todayTotal;
    payload.viewerCount = count;
    payload.viewersOnline = count;
    payload.watching = count;
    this.broadcast({ type: "full", data: payload, ts: payload.ts || now });
  }

  scheduleSaveViewerLog() {
    try {
      if (this._saveTimer) return;
      this._saveTimer = true;
      Promise.resolve()
        .then(() => this.saveViewerLog())
        .catch(() => {})
        .finally(() => {
          this._saveTimer = null;
        });
    } catch (_) {}
  }

  async loadPersistedState() {
    try {
      // Durable Objects can restart between a scorer publishing and a viewer opening
      // the link. Restore the last complete scoreboard before serving HTTP/WS reads.
      const savedLive = await this.state.storage.get("livePayload");
      if (savedLive && typeof savedLive === "object" && !Array.isArray(savedLive)) {
        this.live = { ...this.live, ...savedLive };
        if (savedLive.score && typeof savedLive.score === "object") {
          this.live.score = { ...(this.live.score || {}), ...savedLive.score };
        }
      }
      const raw = await this.state.storage.get("viewerLog");
      if (raw && Array.isArray(raw)) {
        this.viewerLog = new Map(raw);
      } else if (raw && typeof raw === "object") {
        this.viewerLog = new Map(Object.entries(raw));
      }
      const day = await this.state.storage.get("viewerDayKey");
      if (day) this.viewerDayKey = String(day);
      for (const [id, rec] of this.viewerLog) {
        if (rec && rec.online) {
          rec.online = false;
          if (!rec.leftAt) rec.leftAt = rec.lastSeen || Date.now();
          this.viewerLog.set(id, rec);
        }
      }
    } catch (e) {
      this.viewerLog = this.viewerLog || new Map();
    }
  }

  async saveViewerLog() {
    try {
      let entries = [...this.viewerLog.entries()];
      entries.sort((a, b) => ((b[1] && b[1].lastSeen) || 0) - ((a[1] && a[1].lastSeen) || 0));
      entries = entries.slice(0, 400);
      for (const pair of entries) {
        const rec = pair[1];
        if (rec && rec.activities && rec.activities.length > 40) rec.activities = rec.activities.slice(-40);
        if (rec && rec.sessions && rec.sessions.length > 12) rec.sessions = rec.sessions.slice(-12);
      }
      await this.state.storage.put("viewerLog", entries);
      if (this.viewerDayKey) await this.state.storage.put("viewerDayKey", this.viewerDayKey);
    } catch (_) {}
  }

}
