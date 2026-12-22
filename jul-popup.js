/* Pop-up med jul- och nyårsöppettider. Visas en gång per besök (session)
   och slutar visas automatiskt efter nyårsafton. Ta bort skript-taggen
   på sidorna (och den här filen) när den inte behövs längre. */
(function () {
  var SLUT = new Date('2027-01-01T03:00:00+01:00');
  var NYCKEL = 'zazha-jul-2026';
  if (new Date() >= SLUT) return;
  try { if (sessionStorage.getItem(NYCKEL)) return; } catch (e) {}

  var css = '' +
    '.jul-pop{position:fixed;inset:0;z-index:10000;display:flex;align-items:center;justify-content:center;padding:20px;background:rgba(10,6,5,.78);opacity:0;transition:opacity .35s ease}' +
    '.jul-pop.visa{opacity:1}' +
    '.jul-pop-ruta{position:relative;width:min(460px,100%);max-height:calc(100dvh - 40px);transform:translateY(18px) scale(.97);transition:transform .4s cubic-bezier(.2,.8,.2,1)}' +
    '.jul-pop.visa .jul-pop-ruta{transform:none}' +
    '.jul-pop-ruta img{display:block;width:100%;height:auto;max-height:calc(100dvh - 40px);object-fit:contain;box-shadow:0 24px 70px rgba(0,0,0,.6)}' +
    '.jul-pop-stang{position:absolute;top:-14px;right:-14px;width:44px;height:44px;border-radius:50%;border:2px solid #f3e6cf;background:#96140f;color:#f3e6cf;font-size:24px;line-height:1;cursor:pointer;display:flex;align-items:center;justify-content:center;box-shadow:0 6px 18px rgba(0,0,0,.45)}' +
    '.jul-pop-stang:hover{background:#74100c}' +
    '@media (max-width:520px){.jul-pop-stang{top:-10px;right:-6px}}' +
    '@media (prefers-reduced-motion:reduce){.jul-pop,.jul-pop-ruta{transition:none}}';

  function visa() {
    var stil = document.createElement('style'); stil.textContent = css; document.head.appendChild(stil);
    var pop = document.createElement('div');
    pop.className = 'jul-pop';
    pop.setAttribute('role', 'dialog'); pop.setAttribute('aria-modal', 'true'); pop.setAttribute('aria-label', 'Öppettider jul och nyår');
    pop.innerHTML = '<div class="jul-pop-ruta">' +
      '<button type="button" class="jul-pop-stang" aria-label="Stäng">&times;</button>' +
      '<img src="/images/jul-oppettider.jpg" width="900" height="1120" alt="ZAZHA öppettider jul och nyår: ons 23/12 11–01, julafton 24/12 stängt, juldagen fre 25/12 11–01 party, annandag jul lör 26/12 11–01, sön 27/12–tis 29/12 11–23, ons 30/12 11–01, nyårsafton tor 31/12 11–01 party. Välkommen till oss hela julen!">' +
      '</div>';
    var tidigareFokus = document.activeElement;
    var overflow = document.documentElement.style.overflow;
    function stang() {
      try { sessionStorage.setItem(NYCKEL, '1'); } catch (e) {}
      pop.classList.remove('visa');
      document.documentElement.style.overflow = overflow;
      document.removeEventListener('keydown', tangent);
      setTimeout(function () { pop.remove(); }, 400);
      if (tidigareFokus && tidigareFokus.focus) tidigareFokus.focus();
    }
    function tangent(e) { if (e.key === 'Escape') stang(); }
    pop.addEventListener('click', function (e) { if (e.target === pop) stang(); });
    pop.querySelector('.jul-pop-stang').addEventListener('click', stang);
    document.addEventListener('keydown', tangent);
    document.body.appendChild(pop);
    document.documentElement.style.overflow = 'hidden';
    requestAnimationFrame(function () { requestAnimationFrame(function () { pop.classList.add('visa'); }); });
    pop.querySelector('.jul-pop-stang').focus({ preventScroll: true });
  }

  function start() { setTimeout(visa, 700); }
  if (document.readyState === 'complete') start(); else window.addEventListener('load', start);
})();
