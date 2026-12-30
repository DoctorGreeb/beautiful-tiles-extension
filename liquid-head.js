(() => {
  'use strict';
  let modulePromise = null;

  function getHeadModule() {
    if (!modulePromise) {
      modulePromise = import('./liquid-head-3d.js').catch(error => {
        console.error('[Greeb] Cannot initialize 3D head renderer:', error);
        modulePromise = null;
        throw error;
      });
    }
    return modulePromise;
  }

  document.addEventListener('liquid-head-enter', event => {
    getHeadModule().then(module => module.showHead(event.detail));
  });
  document.addEventListener('liquid-head-move', event => {
    if (modulePromise) modulePromise.then(module => module.moveHead(event.detail));
  });
  document.addEventListener('liquid-head-leave', () => {
    if (modulePromise) modulePromise.then(module => module.hideHead());
  });
})();
