/*
 * Puppy & kitten vaccine due-date calculator.
 *
 * Reads locale-specific schedules and copy from the page's
 * <script type="application/json" id="vx-config"> block so the page needs zero
 * inline executable JavaScript (required by the strict script-src CSP).
 */
(function () {
  'use strict';

  var species = document.getElementById('vx-species');
  var dob = document.getElementById('vx-dob');
  var out = document.getElementById('vx-results');
  var configEl = document.getElementById('vx-config');
  if (!species || !dob || !out || !configEl) return;

  var config;
  try {
    config = JSON.parse(configEl.textContent || '');
  } catch (e) {
    return;
  }
  if (!config || !config.schedules) return;

  var fmt = new Intl.DateTimeFormat(config.locale || undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });

  function addWeeks(date, weeks) {
    var d = new Date(date.getTime());
    d.setDate(d.getDate() + weeks * 7);
    return d;
  }

  function render() {
    out.textContent = '';
    var val = dob.value;
    if (!val) return;
    var birth = new Date(val + 'T00:00:00');
    if (isNaN(birth.getTime())) return;

    var items = config.schedules[species.value];
    if (!Array.isArray(items)) return;

    var today = new Date();
    today.setHours(0, 0, 0, 0);

    var usualAgePrefix = config.usualAgePrefix || '';
    var pastSuffix = config.pastSuffix || '';

    items.forEach(function (item) {
      var start = addWeeks(birth, item.lo);
      var end = addWeeks(birth, item.hi);
      var when =
        item.lo === item.hi
          ? fmt.format(start)
          : fmt.format(start) + ' – ' + fmt.format(end);
      var past = end < today;

      var row = document.createElement('div');
      row.className = 'vx-row';

      var left = document.createElement('span');
      var vac = document.createElement('span');
      vac.className = 'vx-vac';
      vac.textContent = item.v;
      var age = document.createElement('span');
      age.className = 'vx-age';
      age.textContent = usualAgePrefix + item.age;
      left.appendChild(vac);
      left.appendChild(document.createElement('br'));
      left.appendChild(age);

      var right = document.createElement('span');
      right.className = 'vx-date' + (past ? ' past' : '');
      right.textContent = when + (past ? pastSuffix : '');

      row.appendChild(left);
      row.appendChild(right);
      out.appendChild(row);
    });

    if (config.note) {
      var note = document.createElement('p');
      note.className = 'vx-age';
      note.style.marginTop = '14px';
      note.textContent = config.note;
      out.appendChild(note);
    }
  }

  species.addEventListener('change', render);
  dob.addEventListener('change', render);
  dob.addEventListener('input', render);
  if (dob.value) render();
})();
