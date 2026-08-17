(function() {
  // Styles for the checkout modal overlay and iframe
  const styleText = `
    .ahnajak-modal-overlay {
      position: fixed;
      top: 0;
      left: 0;
      width: 100vw;
      height: 100vh;
      background: rgba(0, 0, 0, 0.6);
      backdrop-filter: blur(8px);
      -webkit-backdrop-filter: blur(8px);
      display: flex;
      justify-content: center;
      align-items: center;
      z-index: 999999;
      opacity: 0;
      transition: opacity 0.3s ease;
    }
    .ahnajak-modal-container {
      width: 100%;
      max-width: 440px;
      height: 650px;
      position: relative;
      border-radius: 20px;
      overflow: hidden;
      box-shadow: 0 20px 50px rgba(0,0,0,0.5);
      background: #0a0c10;
      border: 1px solid rgba(255,255,255,0.08);
      transform: scale(0.9);
      transition: transform 0.3s ease;
    }
    .ahnajak-modal-iframe {
      width: 100%;
      height: 100%;
      border: none;
      display: block;
    }
    .ahnajak-modal-close {
      position: absolute;
      top: 15px;
      right: 15px;
      width: 30px;
      height: 30px;
      background: rgba(255, 255, 255, 0.05);
      border: 1px solid rgba(255, 255, 255, 0.1);
      border-radius: 50%;
      color: #fff;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 18px;
      cursor: pointer;
      z-index: 10;
      font-family: Arial, sans-serif;
      transition: all 0.2s ease;
    }
    .ahnajak-modal-close:hover {
      background: rgba(239, 68, 68, 0.2);
      color: #ef4444;
      border-color: rgba(239, 68, 68, 0.4);
    }
    @media (max-width: 480px) {
      .ahnajak-modal-overlay {
        align-items: flex-end;
      }
      .ahnajak-modal-container {
        max-width: 100%;
        height: 85vh;
        border-radius: 20px 20px 0 0;
        transform: translateY(100%);
        transition: transform 0.3s cubic-bezier(0.1, 0.76, 0.55, 0.94);
        border-bottom: none;
      }
    }
  `;

  // Inject styles
  const styleEl = document.createElement('style');
  styleEl.textContent = styleText;
  document.head.appendChild(styleEl);

  let activeOverlay = null;
  let activeCallbacks = { onSuccess: null, onError: null };

  // Message Handler for inside the iframe
  function handleIframeMessage(e) {
    if (!e.data || typeof e.data !== 'object') return;
    
    if (e.data.event === 'khqrcc_payment_success') {
      if (activeCallbacks.onSuccess) {
        activeCallbacks.onSuccess({
          transaction_id: e.data.transaction_id,
          amount: e.data.amount,
          status: 'SUCCESS'
        });
      }
      // Wait for the iframe redirect/success animation to show before closing
      setTimeout(closeCheckout, 2500);
    }
    
    if (e.data.event === 'khqrcc_payment_failed') {
      if (activeCallbacks.onError) {
        activeCallbacks.onError({
          status: 'FAILED',
          error: e.data.error
        });
      }
    }
  }

  function closeCheckout() {
    if (!activeOverlay) return;
    
    window.removeEventListener('message', handleIframeMessage);
    
    // Animate out
    activeOverlay.style.opacity = '0';
    const container = activeOverlay.querySelector('.ahnajak-modal-container');
    if (window.innerWidth <= 480) {
      container.style.transform = 'translateY(100%)';
    } else {
      container.style.transform = 'scale(0.9)';
    }

    setTimeout(() => {
      if (activeOverlay && activeOverlay.parentNode) {
        activeOverlay.parentNode.removeChild(activeOverlay);
      }
      activeOverlay = null;
    }, 300);
  }

  const KhqrPayway = {
    openCheckout: function(options) {
      if (activeOverlay) {
        console.warn('Checkout modal is already open.');
        return;
      }

      if (!options.checkout_url) {
        console.error('checkout_url is required.');
        return;
      }

      activeCallbacks.onSuccess = options.onSuccess || null;
      activeCallbacks.onError = options.onError || null;

      // Create overlay
      const overlay = document.createElement('div');
      overlay.className = 'ahnajak-modal-overlay';
      
      const container = document.createElement('div');
      container.className = 'ahnajak-modal-container';
      
      // Close button
      const closeBtn = document.createElement('button');
      closeBtn.className = 'ahnajak-modal-close';
      closeBtn.innerHTML = '&times;';
      closeBtn.onclick = function() {
        if (activeCallbacks.onError) {
          activeCallbacks.onError({ message: 'User closed the checkout modal' });
        }
        closeCheckout();
      };
      
      // Iframe
      const iframe = document.createElement('iframe');
      iframe.className = 'ahnajak-modal-iframe';
      iframe.src = options.checkout_url;
      
      container.appendChild(closeBtn);
      container.appendChild(iframe);
      overlay.appendChild(container);
      document.body.appendChild(overlay);
      
      activeOverlay = overlay;
      
      // Add message event listener
      window.addEventListener('message', handleIframeMessage);
      
      // Trigger animation
      setTimeout(() => {
        overlay.style.opacity = '1';
        if (window.innerWidth <= 480) {
          container.style.transform = 'translateY(0)';
        } else {
          container.style.transform = 'scale(1)';
        }
      }, 50);
    },
    
    closeCheckout: closeCheckout
  };

  // Expose to window
  window.KhqrPayway = KhqrPayway;
})();
