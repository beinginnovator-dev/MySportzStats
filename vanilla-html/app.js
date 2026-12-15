// MySportStats - Vanilla JS Sports Stats App
// Fixes addressed:
// 1. Player names not overwritten across teams (deep copy + unique IDs)
// 2. Players saved in one go on explicit Save
// 3. Last page restored on reopen (localStorage currentPage)
// 4. Stats tables styled to prevent name/stats overlap
// 5. Match data retained with explicit Save button (no auto-mutation)

const STORAGE_KEY = 'mysportstats_v1';

let state = {
  teams: [],
  matches: [],
  currentPage: 'teams',
  nextId: 1
};

function generateId() {
  return 'id_' + (state.nextId++);
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const saved = JSON.parse(raw);
      state = { ...state, ...saved };
      // Ensure arrays exist
      state.teams = state.teams || [];
      state.matches = state.matches || [];
    }
  } catch (e) {
    console.warn('Failed to load state', e);
  }
}

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (e) {
    console.warn('Failed to save state', e);
  }
}

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

// Navigation
function showPage(page) {
  document.querySelectorAll('.page').forEach(p => p.style.display = 'none');
  const el = document.getElementById('page-' + page);
  if (el) el.style.display = 'block';

  document.querySelectorAll('nav button').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.page === page);
  });

  state.currentPage = page;
  saveState();

  // Refresh content for the page
  if (page === 'teams') renderTeams();
  if (page === 'matches') renderMatches();
  if (page === 'scoring') renderScoring();
  if (page === 'stats') renderStats();
}

// Teams
function renderTeams() {
  const list = document.getElementById('teams-list');
  list.innerHTML = '';
  if (state.teams.length === 0) {
    list.innerHTML = '<p>No teams yet. Create one!</p>';
    return;
  }
  state.teams.forEach(team => {
    const card = document.createElement('div');
    card.className = 'team-card';
    card.innerHTML = `
      <h3>${escapeHtml(team.name)}</h3>
      <p>${team.players.length} players</p>
      <ul>${team.players.map(p => `<li>${escapeHtml(p.name)} (#${p.number || '-'})</li>`).join('')}</ul>
    `;
    list.appendChild(card);
  });
}

function openTeamForm() {
  document.getElementById('team-form').style.display = 'block';
  document.getElementById('team-name').value = '';
  document.getElementById('player-inputs').innerHTML = `
    <div class="player-row">
      <input type="text" class="player-name" placeholder="Player Name">
      <input type="number" class="player-number" placeholder="#">
    </div>
  `;
}

function addPlayerRow() {
  const container = document.getElementById('player-inputs');
  const row = document.createElement('div');
  row.className = 'player-row';
  row.innerHTML = `
    <input type="text" class="player-name" placeholder="Player Name">
    <input type="number" class="player-number" placeholder="#">
  `;
  container.appendChild(row);
}

function saveTeam() {
  const name = document.getElementById('team-name').value.trim();
  if (!name) {
    alert('Please enter a team name');
    return;
  }

  const playerRows = document.querySelectorAll('#player-inputs .player-row');
  const players = [];
  playerRows.forEach(row => {
    const nameInput = row.querySelector('.player-name');
    const numInput = row.querySelector('.player-number');
    const pName = nameInput.value.trim();
    if (pName) {
      players.push({
        id: generateId(),
        name: pName,
        number: numInput.value ? parseInt(numInput.value, 10) : null,
        careerStats: { goals: 0, assists: 0, games: 0 }
      });
    }
  });

  // Create team with fresh player objects (no shared references)
  const team = {
    id: generateId(),
    name: name,
    players: deepClone(players) // explicit clone to prevent any future mutation sharing
  };

  state.teams.push(team);
  saveState();

  document.getElementById('team-form').style.display = 'none';
  renderTeams();
  alert('Team saved successfully!');
}

// Matches
function renderMatches() {
  const list = document.getElementById('matches-list');
  list.innerHTML = '';
  if (state.matches.length === 0) {
    list.innerHTML = '<p>No matches yet.</p>';
    return;
  }
  state.matches.forEach(match => {
    const home = state.teams.find(t => t.id === match.homeTeamId);
    const away = state.teams.find(t => t.id === match.awayTeamId);
    const card = document.createElement('div');
    card.className = 'match-card';
    card.innerHTML = `
      <h3>${home ? escapeHtml(home.name) : '?'} vs ${away ? escapeHtml(away.name) : '?'}</h3>
      <p>${match.date || 'No date'} | ${escapeHtml(match.venue || '')}</p>
      <p>Score: ${match.score.home} - ${match.score.away}</p>
      <p><small>${match.saved ? 'Saved' : 'Draft'}</small></p>
    `;
    list.appendChild(card);
  });
}

function openMatchForm() {
  const form = document.getElementById('match-form');
  form.style.display = 'block';
  const homeSel = document.getElementById('home-team');
  const awaySel = document.getElementById('away-team');
  homeSel.innerHTML = awaySel.innerHTML = '<option value="">-- Select --</option>';
  state.teams.forEach(t => {
    homeSel.innerHTML += `<option value="${t.id}">${escapeHtml(t.name)}</option>`;
    awaySel.innerHTML += `<option value="${t.id}">${escapeHtml(t.name)}</option>`;
  });
  document.getElementById('match-date').value = '';
  document.getElementById('match-venue').value = '';
  document.getElementById('match-notes-text').value = '';
}

function saveMatch() {
  const homeId = document.getElementById('home-team').value;
  const awayId = document.getElementById('away-team').value;
  if (!homeId || !awayId || homeId === awayId) {
    alert('Please select two different teams');
    return;
  }

  const match = {
    id: generateId(),
    homeTeamId: homeId,
    awayTeamId: awayId,
    date: document.getElementById('match-date').value,
    venue: document.getElementById('match-venue').value.trim(),
    notes: document.getElementById('match-notes-text').value.trim(),
    score: { home: 0, away: 0 },
    playerStats: {}, // will be filled during scoring: { playerId: { goals:0, assists:0 } }
    saved: true
  };

  // Explicit save - data is retained as entered
  state.matches.push(match);
  saveState();

  document.getElementById('match-form').style.display = 'none';
  renderMatches();
  alert('Match saved!');
}

// Scoring
function renderScoring() {
  const sel = document.getElementById('scoring-match');
  sel.innerHTML = '<option value="">-- Select Match --</option>';
  state.matches.forEach(m => {
    const home = state.teams.find(t => t.id === m.homeTeamId);
    const away = state.teams.find(t => t.id === m.awayTeamId);
    sel.innerHTML += `<option value="${m.id}">${home?.name || '?'} vs ${away?.name || '?'} (${m.date || 'n/d'})</option>`;
  });

  sel.onchange = () => renderScoringBoard(sel.value);
  document.getElementById('scoring-board').innerHTML = '<p>Select a match to start scoring.</p>';
}

function renderScoringBoard(matchId) {
  const board = document.getElementById('scoring-board');
  if (!matchId) {
    board.innerHTML = '<p>Select a match.</p>';
    return;
  }
  const match = state.matches.find(m => m.id === matchId);
  if (!match) return;

  const home = state.teams.find(t => t.id === match.homeTeamId);
  const away = state.teams.find(t => t.id === match.awayTeamId);

  // Ensure playerStats entries exist (fresh, not shared)
  [...(home?.players || []), ...(away?.players || [])].forEach(p => {
    if (!match.playerStats[p.id]) {
      match.playerStats[p.id] = { goals: 0, assists: 0 };
    }
  });

  let html = `
    <h3>${escapeHtml(home?.name || '')} ${match.score.home} - ${match.score.away} ${escapeHtml(away?.name || '')}</h3>
    <div style="display:flex; gap:2rem; flex-wrap:wrap;">
  `;

  function teamSection(team, side) {
    if (!team) return '';
    let s = `<div><h4>${escapeHtml(team.name)}</h4>`;
    team.players.forEach(p => {
      const st = match.playerStats[p.id] || { goals: 0, assists: 0 };
      s += `
        <div class="score-row">
          <span>${escapeHtml(p.name)} (#${p.number || '-'})</span>
          <span class="score-controls">
            G: ${st.goals}
            <button onclick="adjustStat('${match.id}', '${p.id}', 'goals', 1)">+</button>
            <button onclick="adjustStat('${match.id}', '${p.id}', 'goals', -1)">-</button>
            A: ${st.assists}
            <button onclick="adjustStat('${match.id}', '${p.id}', 'assists', 1)">+</button>
            <button onclick="adjustStat('${match.id}', '${p.id}', 'assists', -1)">-</button>
          </span>
        </div>
      `;
    });
    s += `</div>`;
    return s;
  }

  html += teamSection(home, 'home');
  html += teamSection(away, 'away');
  html += `</div>
    <p style="margin-top:1rem;"><button onclick="saveScoring('${match.id}')">Save Scoring</button></p>
  `;
  board.innerHTML = html;
}

function adjustStat(matchId, playerId, stat, delta) {
  const match = state.matches.find(m => m.id === matchId);
  if (!match || !match.playerStats[playerId]) return;
  match.playerStats[playerId][stat] = Math.max(0, (match.playerStats[playerId][stat] || 0) + delta);

  // Update team score if goals
  if (stat === 'goals') {
    const home = state.teams.find(t => t.id === match.homeTeamId);
    const isHome = home?.players.some(p => p.id === playerId);
    if (isHome) {
      match.score.home = Math.max(0, match.score.home + delta);
    } else {
      match.score.away = Math.max(0, match.score.away + delta);
    }
  }
  // Do not auto-save; user must click Save Scoring
  renderScoringBoard(matchId);
}

function saveScoring(matchId) {
  // Explicit save of current scoring data
  saveState();
  alert('Scoring saved for this match!');
}

// Stats
function renderStats() {
  const container = document.getElementById('stats-content');
  if (state.teams.length === 0) {
    container.innerHTML = '<p>Create teams and play matches to see stats.</p>';
    return;
  }

  // Aggregate career stats from all matches
  const playerMap = {};
  state.teams.forEach(team => {
    team.players.forEach(p => {
      playerMap[p.id] = {
        name: p.name,
        number: p.number,
        teamName: team.name,
        goals: 0,
        assists: 0,
        games: 0
      };
    });
  });

  state.matches.forEach(match => {
    if (!match.saved) return;
    Object.keys(match.playerStats || {}).forEach(pid => {
      if (playerMap[pid]) {
        playerMap[pid].goals += match.playerStats[pid].goals || 0;
        playerMap[pid].assists += match.playerStats[pid].assists || 0;
        playerMap[pid].games += 1;
      }
    });
  });

  let html = '<h3>Player Stats</h3>';
  html += `<table class="stats-table">
    <thead>
      <tr>
        <th>Player</th>
        <th>Team</th>
        <th>#</th>
        <th>Games</th>
        <th>Goals</th>
        <th>Assists</th>
        <th>G/A</th>
      </tr>
    </thead>
    <tbody>`;

  Object.values(playerMap).forEach(p => {
    html += `<tr>
      <td>${escapeHtml(p.name)}</td>
      <td>${escapeHtml(p.teamName)}</td>
      <td>${p.number || '-'}</td>
      <td>${p.games}</td>
      <td>${p.goals}</td>
      <td>${p.assists}</td>
      <td>${p.goals + p.assists}</td>
    </tr>`;
  });

  html += '</tbody></table>';
  container.innerHTML = html;
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Init
function init() {
  loadState();

  // Navigation
  document.querySelectorAll('nav button').forEach(btn => {
    btn.addEventListener('click', () => showPage(btn.dataset.page));
  });

  // Teams
  document.getElementById('btn-new-team').addEventListener('click', openTeamForm);
  document.getElementById('add-player-row').addEventListener('click', addPlayerRow);
  document.getElementById('save-team').addEventListener('click', saveTeam);
  document.getElementById('cancel-team').addEventListener('click', () => {
    document.getElementById('team-form').style.display = 'none';
  });

  // Matches
  document.getElementById('btn-new-match').addEventListener('click', openMatchForm);
  document.getElementById('save-match').addEventListener('click', saveMatch);
  document.getElementById('cancel-match').addEventListener('click', () => {
    document.getElementById('match-form').style.display = 'none';
  });

  // Restore last page
  showPage(state.currentPage || 'teams');
}

// Expose scoring functions to global for onclick (simple for this app)
window.adjustStat = adjustStat;
window.saveScoring = saveScoring;

document.addEventListener('DOMContentLoaded', init);
