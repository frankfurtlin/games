/*
 * 索引页交互：只有一件事 —— 按 tag 过滤卡片。
 * 没有框架、没有请求、没有构建依赖；禁用 JS 时所有卡片照常显示。
 */
(function () {
  'use strict';

  var grid = document.getElementById('grid');
  var empty = document.getElementById('empty');
  var chips = Array.prototype.slice.call(document.querySelectorAll('.chip'));
  if (!grid || chips.length === 0) return;

  var cards = Array.prototype.slice.call(grid.querySelectorAll('.card'));

  function apply(tag) {
    var visible = 0;
    cards.forEach(function (card) {
      var tags = (card.getAttribute('data-tags') || '').split(/\s+/);
      var show = !tag || tags.indexOf(tag) !== -1;
      card.hidden = !show;
      if (show) visible += 1;
    });
    if (empty) empty.hidden = visible !== 0;
  }

  chips.forEach(function (chip) {
    chip.addEventListener('click', function () {
      chips.forEach(function (other) {
        other.classList.toggle('is-active', other === chip);
        other.setAttribute('aria-pressed', other === chip ? 'true' : 'false');
      });
      apply(chip.getAttribute('data-filter') || '');
    });
    chip.setAttribute('aria-pressed', chip.classList.contains('is-active') ? 'true' : 'false');
  });
})();
