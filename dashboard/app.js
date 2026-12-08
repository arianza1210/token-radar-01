// Token Radar's page: it reads window.RADAR, which main.ts writes as data.js beside dashboard/.
// Everything it shows comes from that one object — the board, the factors behind each number, the farm
// plan and the live-token table. No network, no framework, no request after the first paint.

(function () {
  var DATA = window.RADAR;
  if (!DATA) return;

  // ---------------------------------------------------------------- formatting

  function usd(n) {
    if (n === null || n === undefined) return '—';
    if (n >= 1e12) return '$' + (n / 1e12).toFixed(2) + 'T';
    if (n >= 1e9) return '$' + (n / 1e9).toFixed(n >= 1e10 ? 1 : 2) + 'B';
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(n >= 1e8 ? 0 : 1) + 'M';
    if (n >= 1e3) return '$' + Math.round(n / 1e3) + 'k';
    return '$' + Math.round(n);
  }
  function exact(n) {
    return '$' + Math.round(n).toLocaleString('en-US');
  }
  function pct(n) {
    if (n === null || n === undefined) return '—';
    return (n > 0 ? '+' : '') + n.toFixed(1) + '%';
  }
  function trend(n) {
    if (n === null || n === undefined) return 'flat';
    return n > 0.05 ? 'up' : n < -0.05 ? 'down' : 'flat';
  }
  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  // ---------------------------------------------------------------- header and stats

  document.getElementById('as-of').textContent = DATA.as_of;
  document.getElementById('model-version').textContent = DATA.model_version;
  document.getElementById('floor').textContent = usd(DATA.floor_usd);

  var top = DATA.rows[0];
  var total = DATA.rows.reduce(function (sum, r) { return sum + r.implied_value_usd; }, 0);
  var watch = DATA.rows.filter(function (r) { return r.rank <= DATA.rows.length; });
  var cards = [
    ['protocols scanned', DATA.protocol_count, 'every protocol DefiLlama tracks at or above $5M of TVL'],
    ['on the watchlist', DATA.watchlist_size, 'no token recorded, at or above the $50M floor'],
    ['rows ranked', DATA.board_size, DATA.early_size + ' of them below the floor, found by the radar'],
    ['largest implied value', top ? usd(top.implied_value_usd) : '—', top ? top.name : ''],
    ['whole board', usd(total), 'the sum of every implied value, a claim not a forecast'],
    ['already trading', DATA.live_size, 'shown apart: their value is the market\'s'],
  ];
  var cal = DATA.calibration || {};
  var integrity = document.getElementById('integrity');
  [
    [DATA.protocol_count, 'protocols read'],
    [DATA.calibration ? DATA.calibration.pairs : '—', 'with a live market cap'],
    [cal.r2 === undefined ? '—' : cal.r2.toFixed(2), 'fit R²'],
    [cal.cvR2 === undefined ? '—' : cal.cvR2.toFixed(2), 'held-out R²'],
    [cal.band === undefined ? '—' : '×' + cal.band.toFixed(1), 'one-sigma band'],
    [DATA.watchlist_size + '/40', 'watchlist covered'],
    [DATA.board_size, 'rows ranked'],
  ].forEach(function (pair) {
    var pill = el('span', 'pill ok');
    pill.appendChild(el('b', null, String(pair[0])));
    pill.appendChild(document.createTextNode(pair[1]));
    integrity.appendChild(pill);
  });

  var stats = document.getElementById('stats');
  cards.forEach(function (c) {
    var box = el('div', 'stat');
    box.appendChild(el('span', null, c[0]));
    box.appendChild(el('b', null, typeof c[1] === 'number' ? String(c[1]) : c[1]));
    box.appendChild(el('small', null, c[2]));
    stats.appendChild(box);
  });

  (function drawOpps() {
    var strip = document.getElementById('opps');
    if (!strip) return;
    var best = DATA.rows
      .filter(function (r) { return r.verdict === 'farm it'; })
      .sort(function (a, b) { return (b.net_per_hour_usd || -1e9) - (a.net_per_hour_usd || -1e9); })
      .slice(0, 5);
    if (!best.length) return;
    strip.appendChild(el('h2', null, 'Top ' + best.length + ' farming opportunities on this snapshot'));
    var row = el('div', 'opps-row');
    best.forEach(function (r, i) {
      var card = el('article', 'opp');
      card.appendChild(el('span', 'opp-rank', '#' + (i + 1)));
      card.appendChild(el('b', 'opp-name', r.name));
      card.appendChild(el('span', 'opp-line', usd(r.implied_value_usd) + ' implied'));
      card.appendChild(el('span', 'opp-line', r.odds_pct.toFixed(1) + '% odds of a token'));
      card.appendChild(el('span', 'opp-net', (r.net_per_hour_usd >= 0 ? '+' : '−') + '$' + Math.abs(r.net_per_hour_usd).toFixed(2) + ' an hour'));
      card.addEventListener('click', function () { active = r; show(r); });
      row.appendChild(card);
    });
    strip.appendChild(row);
  })();

  // ---------------------------------------------------------------- panels A, B and C, under the KPI strip

  (function drawPanels() {
    var A = DATA.accounting;
    var B = DATA.holdout;
    var C = DATA.coverage;
    if (!A || !B || !C) {
      document.getElementById('audit').hidden = true;
      return;
    }
    document.getElementById('accounting-sentence').textContent =
      A.sentence + (A.adds_up ? ' · the parts add to ' + A.total : ' · the parts do not add up');

    var stack = document.getElementById('stack');
    var lead = document.getElementById('legend-lead');
    var aside = document.getElementById('legend-aside');
    var zero = [];
    A.entries.forEach(function (e) {
      if (e.count > 0) {
        var seg = el('i', 'seg');
        seg.dataset.key = e.key;
        seg.style.width = (e.count / A.total) * 100 + '%';
        seg.title = e.count + ' ' + e.short;
        stack.appendChild(seg);
      } else if (e.key !== 'ranked' && e.key !== 'token_live') {
        zero.push(e.count + ' ' + e.short);
        return;
      }
      var li = el('li');
      li.dataset.key = e.key;
      var sw = el('i', 'sw');
      sw.dataset.key = e.key;
      li.appendChild(sw);
      li.appendChild(el('b', null, String(e.count)));
      li.appendChild(el('span', null, e.label));
      (e.key === 'ranked' || e.key === 'token_live' ? lead : aside).appendChild(li);
    });
    if (zero.length > 0) aside.appendChild(el('li', 'zero', zero.join(' · ')));
    document.getElementById('aside-count').textContent = 'set aside · ' + A.set_aside;
    stack.setAttribute('aria-label', A.sentence);

    document.getElementById('holdout-label').textContent = B.label;
    var columns = B.buckets.concat([{ label: 'overall', n: B.overall_n, median_ape_pct: B.overall_median_pct }]);
    var head = document.createElement('tr');
    head.appendChild(el('th', 'corner', 'bucket'));
    columns.forEach(function (c) { head.appendChild(el('th', 'num', c.label)); });
    document.querySelector('#holdout thead').appendChild(head);
    var body = document.querySelector('#holdout tbody');
    [
      ['n', function (c) { return String(c.n); }],
      ['median |APE|', function (c) { return c.n < 3 || c.median_ape_pct === null ? '—' : c.median_ape_pct.toFixed(1) + '%'; }],
    ].forEach(function (line, i) {
      var tr = el('tr');
      if (i === 1) tr.className = 'err-line';
      var th = el('th', null, line[0]);
      th.setAttribute('scope', 'row');
      tr.appendChild(th);
      columns.forEach(function (c) { tr.appendChild(el('td', 'num', line[1](c))); });
      body.appendChild(tr);
    });
    document.getElementById('holdout-note').textContent =
      B.fitted_on + ' fitted, ' + B.scored_on + ' scored · ' + B.note;

    document.getElementById('coverage-line').textContent = C.line;
    document.getElementById('coverage-note').textContent = C.note;
  })();

  // ---------------------------------------------------------------- the hero strip

  (function drawHero() {
    var hero = document.getElementById('hero');
    if (!hero) return;
    (DATA.rows || []).slice(0, 6).forEach(function (row) {
      var card = el('div', 'hero-card');
      card.dataset.slug = row.slug;
      card.appendChild(el('div', 'r', 'RANK ' + row.rank));
      card.appendChild(el('b', null, row.name));
      card.appendChild(el('div', 'v', usd(row.implied_value_usd)));
      card.appendChild(el('div', 'c', (row.category || 'uncategorised') + ' · ' + usd(row.tvl_usd) + ' TVL'));
      card.addEventListener('click', function () {
        var target = body.querySelector('tr[data-slug="' + row.slug + '"]');
        if (target) target.click();
      });
      hero.appendChild(card);
    });
  })();

  // ---------------------------------------------------------------- the filter inputs

  var categories = {};
  var chains = {};
  DATA.rows.forEach(function (r) {
    if (r.category) categories[r.category] = (categories[r.category] || 0) + 1;
    (r.chains || []).forEach(function (ch) { chains[ch] = (chains[ch] || 0) + 1; });
  });
  function fill(select, counts, all) {
    Object.keys(counts)
      .sort(function (a, b) { return counts[b] - counts[a] || (a < b ? -1 : 1); })
      .forEach(function (name) {
        var option = el('option', null, name + ' · ' + counts[name]);
        option.value = name;
        select.appendChild(option);
      });
  }
  fill(document.getElementById('category'), categories);
  fill(document.getElementById('chain'), chains);

  var q = document.getElementById('q');
  var category = document.getElementById('category');
  var chain = document.getElementById('chain');
  var onlyWatchlist = document.getElementById('only-watchlist');
  var verdictFilter = '';
  var body = document.getElementById('rows');
  var empty = document.getElementById('empty');
  var count = document.getElementById('count');
  var maxImplied = DATA.rows[0] ? DATA.rows[0].implied_value_usd : 1;
  var watchlist = {};
  DATA.rows.forEach(function (r) { if (r.tvl_usd >= DATA.floor_usd) watchlist[r.slug] = true; });

  var active = null;
  var sortKey = 'rank';
  var sortDir = 1;

  function keyOf(row, key) {
    if (key === 'rank') return row.rank;
    if (key === 'name') return row.name.toLowerCase();
    if (key === 'tvl') return row.tvl_usd;
    if (key === 'chg') return row.change_7d === null ? -1e9 : row.change_7d;
    if (key === 'age') return row.age_days === null ? -1 : row.age_days;
    if (key === 'odds') return row.odds_pct;
    if (key === 'mult') return row.tvl_usd > 0 ? row.implied_value_usd / row.tvl_usd : 0;
    return row.implied_value_usd;
  }
  function order(rows) {
    var copy = rows.slice();
    copy.sort(function (a, b) {
      var x = keyOf(a, sortKey), y = keyOf(b, sortKey);
      if (x < y) return -1 * sortDir;
      if (x > y) return 1 * sortDir;
      return a.rank - b.rank;
    });
    return copy;
  }

  function matches(row) {
    if (verdictFilter && row.verdict !== verdictFilter) return false;
    if (onlyWatchlist.checked && row.tvl_usd < DATA.floor_usd) return false;
    if (category.value && row.category !== category.value) return false;
    if (chain.value && (row.chains || []).indexOf(chain.value) === -1) return false;
    var needle = q.value.trim().toLowerCase();
    if (!needle) return true;
    var hay = (row.name + ' ' + (row.category || '') + ' ' + (row.chains || []).join(' ')).toLowerCase();
    return hay.indexOf(needle) !== -1;
  }

  function draw() {
    var shown = 0;
    body.textContent = '';
    var fragment = document.createDocumentFragment();
    order(DATA.rows.filter(matches)).forEach(function (row) {
      shown += 1;
      var tr = el('tr');
      tr.dataset.slug = row.slug;
      if (active === row.slug) tr.className = 'is-active';

      tr.appendChild(el('td', 'rank', String(row.rank)));

      var name = el('td', 'name');
      name.appendChild(el('b', null, row.name));
      var chips = el('div', 'chips');
      if (row.category) chips.appendChild(el('span', 'chip cat', row.category));
      (row.chains || []).slice(0, 3).forEach(function (ch) { chips.appendChild(el('span', 'chip', ch)); });
      if ((row.chains || []).length > 3) chips.appendChild(el('span', 'chip', '+' + ((row.chains || []).length - 3)));
      name.appendChild(chips);
      tr.appendChild(name);

      tr.appendChild(el('td', 'num', usd(row.tvl_usd)));
      tr.appendChild(el('td', 'num ' + trend(row.change_7d), pct(row.change_7d)));

      var oddsCell = el('td', 'num');
      oddsCell.appendChild(el('div', 'odds', row.odds_pct.toFixed(1) + '%'));
      oddsCell.title = row.odds_basis;
      tr.appendChild(oddsCell);

      var value = el('td', 'num');
      value.appendChild(el('div', 'value', usd(row.implied_value_usd)));
      var bar = el('div', 'bar');
      var fillBar = el('i');
      fillBar.style.width = Math.max(2, Math.round((row.implied_value_usd / maxImplied) * 100)) + '%';
      bar.appendChild(fillBar);
      value.appendChild(el('div', 'range', usd(row.implied_low_usd) + ' – ' + usd(row.implied_high_usd)));
      value.appendChild(bar);
      tr.appendChild(value);

      var verdict = el('td');
      verdict.appendChild(el('span', 'chipv ' + (row.verdict === 'farm it' ? 'farm' : row.verdict === 'watch' ? 'watch' : 'skip'), row.verdict + ' · $' + row.net_per_hour_usd.toFixed(0) + '/h'));
      tr.appendChild(verdict);

      tr.addEventListener('click', function () { show(row, tr); });
      fragment.appendChild(tr);
    });
    body.appendChild(fragment);
    empty.hidden = shown !== 0;
    count.textContent = shown + ' of ' + DATA.rows.length + ' rows';
  }

  // ---------------------------------------------------------------- the detail panel

  function factor(label, ratio, text) {
    var li = el('li');
    li.appendChild(el('span', null, label));
    var track = el('div', 'track');
    var fillBar = el('i');
    fillBar.style.width = Math.max(2, Math.min(100, Math.round(ratio * 100))) + '%';
    track.appendChild(fillBar);
    li.appendChild(track);
    li.appendChild(el('b', null, text));
    return li;
  }

  function show(row, tr) {
    active = row.slug;
    Array.prototype.forEach.call(body.querySelectorAll('tr'), function (node) {
      node.classList.toggle('is-active', node.dataset.slug === row.slug);
    });
    var panel = document.getElementById('detail');
    panel.textContent = '';

    panel.appendChild(el('div', 'kicker', 'rank ' + row.rank + ' · ' + (row.category || 'uncategorised')));
    panel.appendChild(el('h3', null, row.name));

    if (row.why) {
      var why = el('p', 'why', row.why);
      panel.appendChild(why);
    }

    var big = el('div', 'big', usd(row.implied_value_usd));
    big.appendChild(el('small', null, ' implied value'));
    panel.appendChild(big);

    var m = row.model;
    var factors = el('ul', 'factors');
    factors.appendChild(factor('category', m.category_multiple / 1.4, m.category_multiple.toFixed(2) + '×'));
    factors.appendChild(factor('7-day growth', (m.growth_multiplier - 0.83) / 0.5, m.growth_multiplier.toFixed(2) + '×'));
    factors.appendChild(factor('maturity', (m.maturity_multiplier - 0.55) / 0.45, m.maturity_multiplier.toFixed(2) + '×'));
    factors.appendChild(factor('chains', m.chain_multiplier - 1, m.chain_multiplier.toFixed(2) + '×'));
    panel.appendChild(factors);

    var oddsLine = el('p', 'evidence', 'Odds of a token: ' + row.odds_pct.toFixed(1) + '% — measured on ' + row.odds_basis + '. The band is the middle half of what the market pays per dollar of TVL in ' + (row.category || 'this business') + ': ' + usd(row.implied_low_usd) + ' to ' + usd(row.implied_high_usd) + '.');
    panel.appendChild(oddsLine);

    var farmLine = el('p', 'evidence', row.farm_line);
    panel.appendChild(farmLine);

    var evidence = el('p', 'evidence',
      m.peers_kind === 'measured'
        ? 'The category multiple is measured, not chosen: it is the median market cap over TVL of the ' + m.peers_n + ' protocols in this category whose token already trades in the snapshot.'
        : 'No four protocols in this category trade with a market cap in the snapshot, so the multiple is the table\'s stated value for the business.');
    panel.appendChild(evidence);

    var eq = el('div', 'equation');
    eq.innerHTML =
      'TVL <b>' + exact(row.tvl_usd) + '</b> × category <b>' + m.category_multiple.toFixed(2) + '</b> × growth <b>' +
      m.growth_multiplier.toFixed(2) + '</b> × maturity <b>' + m.maturity_multiplier.toFixed(2) + '</b> × chains <b>' +
      m.chain_multiplier.toFixed(2) + '</b> = <b>' + exact(row.implied_value_usd) + '</b>';
    panel.appendChild(eq);

    var facts = el('dl', 'facts');
    function fact(label, value) {
      var box = el('div');
      box.appendChild(el('dt', null, label));
      box.appendChild(el('dd', null, value));
      facts.appendChild(box);
    }
    fact('TVL', usd(row.tvl_usd));
    fact('7-day change', pct(row.change_7d));
    fact('first tracked', row.listed_at || 'unrecorded');
    fact('age', row.age_days === null ? 'unknown' : row.age_days + ' days');
    fact('chains', (row.chains || []).join(', ') || '—');
    fact('token record', 'no token recorded');
    panel.appendChild(facts);

    var heading = el('h2', null, 'Farm it');
    heading.style.marginTop = '18px';
    panel.appendChild(heading);
    var steps = el('ol', 'steps');
    (row.farm_steps || []).forEach(function (step) { steps.appendChild(el('li', null, step)); });
    panel.appendChild(steps);
  }

  // ---------------------------------------------------------------- the method and the live table

  var notes = [
    'The model reads only the snapshot\'s ten fields and never special-cases a protocol name: the same function scores every row.',
    'Category multiple: what a token in that business trades at, per dollar of TVL it secures. Where the snapshot carries four or more protocols in the category whose token already trades, it is their measured median market cap over TVL; otherwise it is a stated figure for the business (chain 1.40, CDP 0.42, derivatives and perps 0.40, DEXs 0.34, lending 0.30, RWA 0.26, yield 0.20, risk curators 0.18, allocators 0.16, staking pools and wrappers 0.08 to 0.12).',
    'Growth: the seven-day TVL change, clamped to −50 to +100 per cent, counted at a third of its weight, so a hot week lifts a row without letting one print a number.',
    'Maturity: 0.55 at the protocol\'s first day to 1.00 at four years, because a protocol that has held TVL through a cycle is worth more per dollar than one tracked last month.',
    'Chains: 1.00 on one chain, +0.04 a chain up to 1.16, because the same TVL is less fragile when it is spread.',
    'The board carries the whole watchlist as its floor and every pre-token protocol below the $50M floor it can rank, which is where a launch is cheapest to find.',
    'A protocol here records no token on DefiLlama; that is not proof it has none. Its implied value is this page\'s claim, and every constant above is in data.js so a reader can argue with it.',
    'Two numbers, two questions: the rank and the implied value ask what a token would be worth if it landed; the odds ask how likely a token is, from how often protocols in this business and this age band carry one; the verdict asks whether farming it pays, at $150 an hour for the work or more as worth it and under $40 as not.',
  ];
  var noteList = document.getElementById('notes');
  notes.forEach(function (text) { noteList.appendChild(el('li', null, text)); });

  (function drawPeers() {
    var byCat = {};
    DATA.rows.forEach(function (r) {
      var key = r.category || 'uncategorised';
      byCat[key] = byCat[key] || { n: 0, multiple: r.model.category_multiple, kind: r.model.peers_kind, peers: r.model.peers_n };
      byCat[key].n += 1;
    });
    var body2 = document.querySelector('#peers tbody');
    Object.keys(byCat).sort(function (a, b) { return byCat[b].n - byCat[a].n; }).forEach(function (key) {
      var info = byCat[key];
      var tr = el('tr');
      tr.appendChild(el('td', null, key));
      tr.appendChild(el('td', 'num', info.multiple.toFixed(2) + '×'));
      tr.appendChild(el('td', 'num', info.kind === 'measured' ? String(info.peers) : '—'));
      tr.appendChild(el('td', 'num', String(info.n)));
      tr.appendChild(el('td', null, info.kind === 'measured' ? 'measured median' : 'stated figure'));
      body2.appendChild(tr);
    });
  })();

  (function drawScatter() {
    var rows = DATA.rows.filter(function (r) { return r.tvl_usd > 0 && r.implied_value_usd > 0; });
    if (!rows.length) return;
    var W = 1200, H = 320, pad = 44;
    var xs = rows.map(function (r) { return Math.log10(r.tvl_usd); });
    var ys = rows.map(function (r) { return Math.log10(r.implied_value_usd); });
    var x0 = Math.min.apply(null, xs), x1 = Math.max.apply(null, xs);
    var y0 = Math.min.apply(null, ys), y1 = Math.max.apply(null, ys);
    var sx = function (v) { return pad + ((Math.log10(v) - x0) / (x1 - x0 || 1)) * (W - pad * 2); };
    var sy = function (v) { return H - pad - ((Math.log10(v) - y0) / (y1 - y0 || 1)) * (H - pad * 2); };
    var svg = '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="TVL against implied value">';
    for (var i = 0; i <= 4; i++) {
      var gy = pad + (i * (H - pad * 2)) / 4;
      var gx = pad + (i * (W - pad * 2)) / 4;
      svg += '<line class="grid" x1="' + pad + '" y1="' + gy + '" x2="' + (W - pad) + '" y2="' + gy + '"/>';
      svg += '<line class="grid" x1="' + gx + '" y1="' + pad + '" x2="' + gx + '" y2="' + (H - pad) + '"/>';
    }
    svg += '<line class="axis" x1="' + pad + '" y1="' + (H - pad) + '" x2="' + (W - pad) + '" y2="' + (H - pad) + '"/>';
    svg += '<line class="axis" x1="' + pad + '" y1="' + pad + '" x2="' + pad + '" y2="' + (H - pad) + '"/>';
    // diagonal: implied = TVL
    var lo = Math.max(x0, y0), hi = Math.min(x1, y1);
    if (hi > lo) {
      svg += '<line class="guide" x1="' + sx(Math.pow(10, lo)) + '" y1="' + sy(Math.pow(10, lo)) + '" x2="' + sx(Math.pow(10, hi)) + '" y2="' + sy(Math.pow(10, hi)) + '"/>';
    }
    rows.forEach(function (r) {
      svg += '<circle class="dot" cx="' + sx(r.tvl_usd).toFixed(1) + '" cy="' + sy(r.implied_value_usd).toFixed(1) + '" r="' + (r.rank <= 10 ? 5 : 3.2) + '"><title>' + r.name + ' · TVL ' + usd(r.tvl_usd) + ' · implied ' + usd(r.implied_value_usd) + '</title></circle>';
    });
    svg += '<text class="label" x="' + pad + '" y="' + (H - 14) + '">TVL →</text>';
    svg += '<text class="label" x="12" y="' + (pad - 12) + '">implied value ↑</text>';
    svg += '</svg>';
    document.getElementById('scatter').innerHTML = svg;
  })();

  (function drawChecks() {
    var grid = document.getElementById('checkgrid');
    var c = DATA.calibration || {};
    [
      ['calibration pairs', String(c.pairs || 0), 'protocols with a market cap and a TVL'],
      ['log-log slope', c.slope === undefined ? '—' : c.slope.toFixed(2), 'market cap per dollar of TVL, as an exponent'],
      ['fit R²', c.r2 === undefined ? '—' : c.r2.toFixed(3), 'how much of the spread the fit explains'],
      ['held-out R²', c.cvR2 === undefined ? '—' : c.cvR2.toFixed(3), 'five folds, a fifth held out each time'],
      ['one-sigma band', c.band === undefined ? '—' : '×' + c.band.toFixed(2), 'the fit\'s own error, in value'],
      ['rows ranked', String(DATA.board_size), 'each with odds, a band and a verdict'],
    ].forEach(function (triple) {
      var box = el('div');
      box.appendChild(el('dt', null, triple[0]));
      var dd = el('dd', null, triple[1]);
      dd.appendChild(el('small', null, triple[2]));
      box.appendChild(dd);
      grid.appendChild(box);
    });
  })();

  var liveBody = document.getElementById('live-rows');
  (DATA.live || []).slice(0, 12).forEach(function (row) {
    var tr = el('tr');
    tr.appendChild(el('td', 'name', row.name + (row.symbol ? ' · ' + row.symbol : '')));
    tr.appendChild(el('td', 'num', usd(row.tvl_usd)));
    tr.appendChild(el('td', 'num', usd(row.mcap_usd)));
    var ratio = row.tvl_usd > 0 && row.mcap_usd ? row.mcap_usd / row.tvl_usd : null;
    tr.appendChild(el('td', 'num', ratio === null ? '—' : ratio.toFixed(2) + '×'));
    liveBody.appendChild(tr);
  });

  // ---------------------------------------------------------------- wiring

  Array.prototype.forEach.call(document.querySelectorAll('button.vf'), function (b) {
    b.addEventListener('click', function () {
      verdictFilter = b.dataset.v;
      Array.prototype.forEach.call(document.querySelectorAll('button.vf'), function (o) { o.classList.toggle('on', o === b); });
      draw();
    });
  });

  [q, category, chain, onlyWatchlist].forEach(function (node) {
    node.addEventListener('input', draw);
    node.addEventListener('change', draw);
  });
  document.getElementById('reset').addEventListener('click', function () {
    q.value = '';
    category.value = '';
    chain.value = '';
    onlyWatchlist.checked = false;
    verdictFilter = '';
    Array.prototype.forEach.call(document.querySelectorAll('button.vf'), function (o) { o.classList.toggle('on', o.dataset.v === ''); });
    active = null;
    document.getElementById('detail').textContent = '';
    var hint = el('p', 'pick', 'Pick a row to see how its number was built and what to do about it.');
    document.getElementById('detail').appendChild(hint);
    draw();
  });

  var sortButtons = Array.prototype.slice.call(document.querySelectorAll('button.sort'));
  function markSort() {
    sortButtons.forEach(function (b) {
      var on = b.dataset.key === sortKey;
      b.classList.toggle('on', on);
      b.classList.toggle('asc', on && sortDir === 1);
    });
  }
  sortButtons.forEach(function (b) {
    b.addEventListener('click', function () {
      var key = b.dataset.key;
      if (key === sortKey) sortDir = -sortDir;
      else { sortKey = key; sortDir = key === 'name' || key === 'rank' ? 1 : -1; }
      markSort();
      draw();
    });
  });
  markSort();

  function drawChart() {
    var byCat = {};
    DATA.rows.forEach(function (r) {
      var key = r.category || 'uncategorised';
      byCat[key] = (byCat[key] || 0) + r.implied_value_usd;
    });
    var entries = Object.keys(byCat).map(function (k) { return [k, byCat[k]]; })
      .sort(function (a, b) { return b[1] - a[1]; }).slice(0, 8);
    var max = entries.length ? entries[0][1] : 1;
    var chart = document.getElementById('chart');
    chart.textContent = '';
    entries.forEach(function (pair) {
      var row = el('div', 'chart-row');
      row.appendChild(el('b', null, pair[0]));
      var bar = el('div', 'chart-bar');
      var fillBar = el('i');
      fillBar.style.width = Math.max(3, Math.round((pair[1] / max) * 100)) + '%';
      bar.appendChild(fillBar);
      row.appendChild(bar);
      row.appendChild(el('span', null, usd(pair[1])));
      chart.appendChild(row);
    });
  }
  drawChart();

  draw();
  if (DATA.rows.length > 0) show(DATA.rows[0], null);
})();
