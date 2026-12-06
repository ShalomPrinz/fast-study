import { Router } from 'express';
import { getExtensionSeen } from '../extensionSeen.js';

const router = Router();

// Whether the extension has ever called this server; the resync for the `extension:seen` event.
router.get('/extension', (req, res) => res.json(getExtensionSeen()));

export default router;
