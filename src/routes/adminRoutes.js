import express from 'express';
import multer from 'multer';
import AuditLog from '../models/AuditLog.js';
import {
  getStats,
  generateQRBatch,
  getQRGroups,
  getQRsByGroup,
  toggleBatchPrintStatus,
  updateQRBatch,
  deleteQRBatch,
  getQRById,
  updateQRStatus,
  updateAdminQRDetails,
  adminRenewQR,
  adminAddAddonQuota,
  getAdminProducts,
  getAdminProductById,
  createAdminProduct,
  updateAdminProduct,
  deleteAdminProduct,
  uploadProductImage,
  uploadQRTypeImage,
  uploadOrderReceipt,
  getUsers,
  getUserById,
  getQRUsers,
  getQRUserById,
  updateUserStatus,
  updateAdminUser,
  getVehicles,
  updateAdminVehicle,
  getEmergencyAlerts,
  getScanLogs,
  getPackages,
  createPackage,
  updatePackage,
  deletePackage,
  restorePackage,
  getSettings,
  updateSettings,
  getTags,
  createTag,
  updateTag,
  deleteTag,
  restoreTag,
  getQRTypes,
  createQRType,
  updateQRType,
  deleteQRType,
  restoreQRType,
  getQRFormats,
  createQRFormat,
  updateQRFormat,
  deleteQRFormat,
  restoreQRFormat,
  getNextSequenceNumber,
  getScanReasons,
  createScanReason,
  updateScanReason,
  deleteScanReason,
  restoreScanReason,
  getAdminOrders,
  updateAdminOrderStatus,
  cancelShipPrimeOrder,
  generateShipPrimeLabel,
  returnShipPrimeOrder,
  trackShipPrimeOrder,
  getShipPrimeWallet,
  getAdminOrderStats,
  processOrderRefund,
  getAdminUserBankDetails,
  getAvailableTagsForOrder,
  getContactMessages,
  markContactMessageRead,
  deleteContactMessage,
  getDealers,
  createDealer,
  verifyDealer,
  assignQRToDealer,
  unassignQRFromDealer,
  getDealerQRs,
  getFaqs,
  createFaq,
  updateFaq,
  deleteFaq
} from '../controllers/adminController.js';
import {
  createPartnerProduct,
  getPartnerProducts,
  updatePartnerProduct,
  deletePartnerProduct,
  getPartnerOrders,
  getAvailablePartnerTags,
  updatePartnerOrderStatus,
  cancelShipPrimePartnerOrder,
  generateShipPrimePartnerLabel,
  returnShipPrimePartnerOrder
} from '../controllers/partnerAdminController.js';
import { protect, adminOnly } from '../middlewares/authMiddleware.js';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 } // 10MB limit
});

const router = express.Router();

router.use(protect, adminOnly);

router.get('/stats', getStats);
router.get('/dashboard', getStats);
import { generatePDFBatch } from '../controllers/pdfController.js';

router.post('/qr/generate', generateQRBatch);
router.post('/qr/generate-pdf', generatePDFBatch);
router.get('/qr/next-number', getNextSequenceNumber);
router.get('/qr/groups', getQRGroups);
router.get('/qr/batches', getQRGroups);
router.get('/qr/group/:groupName', getQRsByGroup);
router.put('/qr/batch/:batchId', updateQRBatch);
router.delete('/qr/batch/:batchId', deleteQRBatch);
router.put('/qr/batch/:batchId/print-status', toggleBatchPrintStatus);
router.get('/qr/:id', getQRById);
router.put('/qr/:id/status', updateQRStatus);
router.put('/qr/:id/details', updateAdminQRDetails);
router.post('/qr/:id/renew', adminRenewQR);
router.post('/add-quota', adminAddAddonQuota);
router.get('/audit-logs', async (req, res) => {
  try {
    const logs = await AuditLog.find().sort({ createdAt: -1 }).limit(50);
    res.json({ success: true, logs });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.get('/products', getAdminProducts);
router.get('/products/:id', getAdminProductById);
router.post('/products/upload-image', upload.single('image'), uploadProductImage);
router.post('/products', createAdminProduct);
router.put('/products/:id', updateAdminProduct);
router.delete('/products/:id', deleteAdminProduct);

router.get('/tags', getTags);
router.post('/tags', createTag);
router.put('/tags/:id', updateTag);
router.delete('/tags/:id', deleteTag);
router.put('/tags/:id/restore', restoreTag);

router.get('/qr-types', getQRTypes);
router.post('/qr-types/upload-image', upload.single('image'), uploadQRTypeImage);
router.post('/qr-types', createQRType);
router.put('/qr-types/:id', updateQRType);
router.delete('/qr-types/:id', deleteQRType);
router.put('/qr-types/:id/restore', restoreQRType);

router.get('/qr-fors', getQRTypes);
router.post('/qr-fors', createQRType);
router.put('/qr-fors/:id', updateQRType);
router.delete('/qr-fors/:id', deleteQRType);
router.put('/qr-fors/:id/restore', restoreQRType);

router.get('/qr-formats', getQRFormats);
router.post('/qr-formats', createQRFormat);
router.put('/qr-formats/:id', updateQRFormat);
router.delete('/qr-formats/:id', deleteQRFormat);
router.put('/qr-formats/:id/restore', restoreQRFormat);

router.get('/scan-reasons', getScanReasons);
router.post('/scan-reasons', createScanReason);
router.put('/scan-reasons/:id', updateScanReason);
router.delete('/scan-reasons/:id', deleteScanReason);
router.put('/scan-reasons/:id/restore', restoreScanReason);

router.get('/orders/stats', getAdminOrderStats);
router.get('/orders/available-tags', getAvailableTagsForOrder);
router.get('/orders', getAdminOrders);
router.post('/orders/upload-receipt', upload.single('file'), uploadOrderReceipt);
router.patch('/orders/:id/status', updateAdminOrderStatus);
router.post('/orders/:id/refund', processOrderRefund);
router.post('/orders/:id/shipprime-label', generateShipPrimeLabel);
router.post('/orders/:id/shipprime-cancel', cancelShipPrimeOrder);
router.post('/orders/:id/shipprime-return', returnShipPrimeOrder);
router.get('/orders/:id/shipprime-track', trackShipPrimeOrder);
router.get('/shipprime-wallet', getShipPrimeWallet);
router.get('/users', getUsers);
router.get('/users/:id', getUserById);
router.get('/users/:id/bank-details', getAdminUserBankDetails);
router.put('/users/:id', updateAdminUser);
router.put('/users/:id/status', updateUserStatus);

router.get('/qr-users', getQRUsers);
router.get('/qr-users/:id', getQRUserById);

router.get('/vehicles', getVehicles);
router.put('/vehicles/:id', updateAdminVehicle);
router.get('/emergency-alerts', getEmergencyAlerts);
router.get('/scan-logs', getScanLogs);

router.get('/packages', getPackages);
router.post('/packages', createPackage);
router.put('/packages/:id', updatePackage);
router.delete('/packages/:id', deletePackage);
router.put('/packages/:id/restore', restorePackage);

router.get('/settings', getSettings);
router.put('/settings', updateSettings);

router.get('/contact-messages', getContactMessages);
router.put('/contact-messages/:id/read', markContactMessageRead);
router.delete('/contact-messages/:id', deleteContactMessage);

router.get('/dealers', getDealers);
router.get('/dealers/:id/qrs', getDealerQRs);
router.post('/dealers', createDealer);
router.patch('/dealers/:id/verify', verifyDealer);
router.post('/dealers/assign-qr', assignQRToDealer);
router.post('/dealers/unassign-qr', unassignQRFromDealer);

// Partner Bulk Ordering (Admin Side)
router.get('/partner-products', getPartnerProducts);
router.post('/partner-products', createPartnerProduct);
router.put('/partner-products/:id', updatePartnerProduct);
router.delete('/partner-products/:id', deletePartnerProduct);

router.get('/partner-orders', getPartnerOrders);
router.get('/partner-orders/available-tags', getAvailablePartnerTags);
router.put('/partner-orders/:id/status', updatePartnerOrderStatus);
router.post('/partner-orders/:id/shipprime-label', generateShipPrimePartnerLabel);
router.post('/partner-orders/:id/shipprime-cancel', cancelShipPrimePartnerOrder);
router.post('/partner-orders/:id/shipprime-return', returnShipPrimePartnerOrder);

// FAQs
router.get('/faqs', getFaqs);
router.post('/faqs', createFaq);
router.put('/faqs/:id', updateFaq);
router.delete('/faqs/:id', deleteFaq);

export default router;
