'use strict';
const controls = document.querySelector('#layouts fieldset');
const screen = document.querySelector('picture img');
const phone = document.querySelector('picture source');
const descriptions = {
  harbor: 'Harbor shows all inboxes with unread counts, automatic filters and a message about cover proofs.',
  nightshift: 'Nightshift shows the same inbox in dark mode.',
  paper: 'Paper shows the inbox in warm tones.'
};
function preview() {
  const key = controls.querySelector(':checked').value;
  document.documentElement.dataset.layout = key;
  phone.srcset = key + '-phone.png';
  screen.src = key + '.png';
  document.querySelector('.workflow img').src = key + '-reader.png';
  screen.alt = descriptions[key];
}
controls.addEventListener('change', preview);
window.addEventListener('pageshow', preview);
controls.hidden = false;
