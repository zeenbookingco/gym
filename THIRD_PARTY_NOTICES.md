# Third-party notices

Zeen Gym is proprietary software of Zeen Booking Co Inc (see LICENSE). It uses these open-source components,
each under its own permissive license:

| Component | Use | License |
|---|---|---|
| express | web server | MIT |
| stripe (stripe-node) | Stripe API client | MIT |
| jsQR 1.4.0 (`public/vendor/jsQR.js`) | reading QR codes from the kiosk camera on browsers without BarcodeDetector | Apache-2.0 (full text in `public/vendor/jsQR-LICENSE.txt`) |

The QR code and Code 128 barcode generators (`lib/codes.js`) were written from scratch for this project.
