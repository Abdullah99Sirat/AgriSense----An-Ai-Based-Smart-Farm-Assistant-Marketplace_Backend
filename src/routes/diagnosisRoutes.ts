import { Router } from 'express';
import multer from 'multer';
import {
  scanLeaf,
  getDiagnosisHistory,
  getDiagnosisDetail,
  requestReview,
} from '../controllers/diagnosisController';
import { authenticateToken, requireActiveAccount, requireRole } from '../middleware/authMiddleware';
import { localUploadsDir } from '../services/storageService';

const router = Router();

// Temporary upload handling. The destination is the same absolute directory the
// storage service cleans up and rotates, so a server started from a different
// working directory cannot leave files where nothing will ever remove them.
const upload = multer({
  dest: localUploadsDir(),
  limits: {
    fileSize: 10 * 1024 * 1024 // 10MB max upload
  }
});

// Routes
router.post('/scan', authenticateToken, requireActiveAccount, requireRole('FARMER'), upload.single('image'), scanLeaf);
router.get('/history', authenticateToken, requireActiveAccount, requireRole('FARMER'), getDiagnosisHistory);
router.post('/:id/review', authenticateToken, requireActiveAccount, requireRole('FARMER'), requestReview);
router.get('/:id', authenticateToken, requireActiveAccount, requireRole('FARMER'), getDiagnosisDetail);

export default router;
