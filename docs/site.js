const layouts = document.querySelector('#layouts fieldset');
const preview = document.querySelector('figure');
function renderLayout() {
  const selected = layouts.querySelector('input:checked');
  const name = selected.labels[0].textContent.trim();
  preview.dataset.layout = selected.value;
  for (const image of preview.querySelectorAll('img')) {
    const phone = image.classList.contains('phone');
    image.src = selected.value + (phone ? '-phone.png' : '.png');
    image.alt = name + ' inbox on ' + (phone ? 'a phone' : 'desktop') + ' with fictional messages';
  }
}
layouts.addEventListener('change', renderLayout);
window.addEventListener('pageshow', renderLayout);
layouts.hidden = false;
