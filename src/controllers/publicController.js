import QRCode from '../models/QRCode.js';
import User from '../models/User.js';
import Vehicle from '../models/Vehicle.js';
import Subscription from '../models/Subscription.js';
import QuotaWallet from '../models/QuotaWallet.js';
import QuotaTransaction from '../models/QuotaTransaction.js';
import EmergencyAlert from '../models/EmergencyAlert.js';
import ScanLog from '../models/ScanLog.js';
import SystemSetting from '../models/SystemSetting.js';
import ScanReason from '../models/ScanReason.js';
import Order from '../models/Order.js';
import Product from '../models/Product.js';
import Newsletter from '../models/Newsletter.js';
import ContactInquiry from '../models/ContactInquiry.js';
import AuditLog from '../models/AuditLog.js';
import Notification from '../models/Notification.js';
import FAQ from '../models/FAQ.js';
import { sendFCMNotificationToUser } from '../utils/fcmSender.js';
import {
  initiateOmixoMaskedCall,
  createOmixoMaskedSession,
  verifyOmixoWebhookSignature,
  extractLast10Digits
} from '../utils/omixo.js';
import { sendQRActivationEmail } from '../utils/emailService.js';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import PhoneOTP from '../models/PhoneOTP.js';
import { sendSMS } from '../utils/smsService.js';

export const getPublicSettings = async (req, res) => {
  try {
    const settings = await SystemSetting.findOne();
    if (!settings) {
      return res.status(200).json({ success: true, settings: {} });
    }
    // Only return fields safe for public website
    res.status(200).json({
      success: true,
      settings: {
        websiteOfferText: settings.websiteOfferText,
        supportPhone: settings.supportPhone,
        supportEmail: settings.supportEmail,
        homepagePricing: settings.homepagePricing
      }
    });
  } catch (error) {
    console.error('Error fetching public settings:', error);
    res.status(500).json({ success: false, message: 'Server error' });
  }
};

export const getPublicFaqs = async (req, res) => {
  try {
    const { home } = req.query;
    const query = { isActive: true };
    if (home === 'true') {
      query.showOnHome = true;
    }
    const faqs = await FAQ.find(query).sort({ order: 1, createdAt: -1 });
    res.status(200).json({ success: true, faqs });
  } catch (error) {
    console.error('Error fetching public FAQs:', error);
    res.status(500).json({ success: false, message: 'Server error' });
  }
};

export const getPublicScanReasons = async (req, res) => {
  try {
    const { token } = req.query;
    // Find the QR code to see what QRType (qrTypeId) it is
    let applicableTypeId = null;
    if (token) {
      const qr = await QRCode.findOne({ publicToken: token }).select('qrTypeId');
      if (qr && qr.qrTypeId) {
        applicableTypeId = qr.qrTypeId;
      }
    }

    let filter = { isActive: true, isDeleted: { $ne: true } };

    if (applicableTypeId) {
      filter.$or = [
        { applicableTo: null },
        { applicableTo: applicableTypeId }
      ];
    } else {
      filter.applicableTo = null;
    }

    const reasons = await ScanReason.find(filter).sort({ order: 1, createdAt: 1 });

    res.json({ success: true, reasons: reasons || [] });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const getQRInfoByToken = async (req, res) => {
  try {
    const { token } = req.params;
    const qr = await QRCode.findOne({ publicToken: token })
      .populate('userId', 'name phone status email')
      .populate('vehicleId');

    const ipAddress = req.headers['x-forwarded-for'] || req.socket.remoteAddress || '';
    const userAgent = req.headers['user-agent'] || '';
    const device = /mobile/i.test(userAgent) ? 'Mobile' : 'Desktop';

    if (!qr) {
      return res.json({
        success: false,
        status: 'INVALID',
        message: 'Invalid or unknown QR code scanned'
      });
    }

    // Log Scan Event (with 10-second deduplication for same QR + IP to avoid React StrictMode/double mount duplicate entries)
    const eventType = qr.status === 'ACTIVE' ? 'SCAN_VIEW' : (['GENERATED', 'IN STOCK', 'SOLD'].includes(qr.status) ? 'REGISTRATION_VIEW' : 'SCAN_VIEW');
    const tenSecondsAgo = new Date(Date.now() - 10 * 1000);
    
    ScanLog.findOne({
      qrId: qr._id,
      ipAddress,
      eventType,
      createdAt: { $gte: tenSecondsAgo }
    }).then((recentLog) => {
      if (!recentLog) {
        ScanLog.create({
          qrId: qr._id,
          copyCode: qr.copyCode,
          productId: qr.productId,
          publicToken: token,
          userId: qr.userId?._id,
          vehicleId: qr.vehicleId?._id,
          vehicleNumber: qr.vehicleId?.vehicleNumber,
          eventType,
          ipAddress,
          userAgent,
          device
        }).catch(() => {});
      }
    }).catch(() => {});

    // Unregistered / Physical / Digital QR -> Directly open Registration Form
    if (['GENERATED', 'IN STOCK', 'SOLD'].includes(qr.status)) {
      const isVehicleTag = qr.isVehicle !== false;
      const isDigital = qr.qrType === 'DIGITAL' || qr.batchId === 'STORE-DIGITAL';
      const secCode = qr.securityCode || (qr.productId ? qr.productId.replace(/\D/g, '').padStart(4, '0').slice(-4) : null);

      return res.json({
        success: true,
        status: 'UNREGISTERED',
        productId: qr.productId,
        copyCode: qr.copyCode,
        isVehicle: isVehicleTag,
        isDigital,
        qrType: qr.qrType || (isDigital ? 'DIGITAL' : 'PHYSICAL'),
        category: qr.category || (!isVehicleTag ? 'NON_VEHICLE' : 'VEHICLE'),
        qrFor: qr.qrFor || 'Car',
        securityCode: secCode,
        message: 'This QR is ready for registration'
      });
    }

    if (qr.status === 'ACTIVE' || qr.status === 'EXPIRED' || qr.status === 'SUSPENDED') {
      // Check for automatic expiration
      let currentStatus = qr.status;
      if (currentStatus === 'ACTIVE' && qr.expiryDate && new Date(qr.expiryDate) < new Date()) {
        qr.status = 'EXPIRED';
        await qr.save();
        currentStatus = 'EXPIRED';
      }

      // Check user wallet quota
      const wallet = await QuotaWallet.findOne({ qrId: qr._id });
      // If expired or suspended, completely disable calls and messages regardless of quota
      const canCall = (currentStatus === 'EXPIRED' || currentStatus === 'SUSPENDED') ? false : (wallet ? wallet.callBalance > 0 : false);
      const canMessage = (currentStatus === 'EXPIRED' || currentStatus === 'SUSPENDED') ? false : (wallet ? wallet.messageBalance > 0 : false);

      // Extract plate / item info
      const isVehicleTag = qr.isVehicle !== false;
      const rawPlate = qr.vehicleId?.vehicleNumber || '';
      const cleanPlate = rawPlate.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
      const maskedPlate = isVehicleTag
        ? (cleanPlate.length >= 4 
            ? `${cleanPlate.slice(0, cleanPlate.length - 4)}${'*'.repeat(4)}`
            : '****')
        : '••••';

      return res.json({
        success: true, // Return true so the frontend proceeds to normal flow
        status: currentStatus,
        copyCode: qr.copyCode,
        isVehicle: isVehicleTag,
        category: qr.category || (isVehicleTag ? 'VEHICLE' : 'NON_VEHICLE'),
        qrFor: qr.qrFor || (isVehicleTag ? 'Car' : 'Item'),
        requiresVerification: true,
        maskedPlate,
        vehicleBrand: qr.vehicleId?.vehicleBrand,
        vehicleName: qr.vehicleId?.vehicleName,
        itemName: qr.vehicleId?.itemName || qr.vehicleId?.vehicleName,
        itemType: qr.vehicleId?.itemType || qr.vehicleId?.vehicleBrand,
        canCall,
        canMessage,
        expiryDate: qr.expiryDate
      });
    }

    res.json({ success: false, status: qr.status, message: `QR status: ${qr.status}` });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const verifyPlateLast4Digits = async (req, res) => {
  try {
    const { token } = req.params;
    const { last4Digits, securityCode, scannerPhone, callerPhone } = req.body;

    const ipAddress = req.headers['x-forwarded-for'] || req.socket.remoteAddress || '';
    const userAgent = req.headers['user-agent'] || '';
    const device = /mobile/i.test(userAgent) ? 'Mobile' : 'Desktop';

    const cleanScanner = (callerPhone || scannerPhone || '').trim().replace(/\D/g, '').slice(-10);
    const inputDigits = String(last4Digits || securityCode || '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();

    const qr = await QRCode.findOne({ publicToken: token })
      .populate('userId', 'name phone')
      .populate('vehicleId');

    if (!qr || !['ACTIVE', 'EXPIRED', 'SUSPENDED'].includes(qr.status)) {
      return res.status(400).json({ success: false, message: 'QR is not active' });
    }

    const isVehicleTag = qr.isVehicle !== false;
    const requiredLength = 4;

    if (!inputDigits || inputDigits.length !== requiredLength) {
      return res.status(400).json({ success: false, message: `Please provide the ${requiredLength}-digit code` });
    }

    let isMatch = false;

    if (!isVehicleTag) {
      // Non-Vehicle Tag: Match against last 4 digits of Tag ID (e.g. SD0001 -> 0001)
      const actualLast4 = (qr.productId || '').replace(/\D/g, '').padStart(4, '0').slice(-4);
      isMatch = (inputDigits === actualLast4);
    } else {
      // Vehicle Tag: Match against last 4 characters of vehicle number plate
      const fullPlate = (qr.vehicleId?.vehicleNumber || '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
      const actualLast4 = fullPlate.slice(-4);
      isMatch = (inputDigits === actualLast4);
    }

    if (!isMatch) {
      // Log Failed Verification Attempt
      ScanLog.create({
        qrId: qr._id,
        copyCode: qr.copyCode,
        productId: qr.productId,
        publicToken: token,
        userId: qr.userId?._id,
        vehicleId: qr.vehicleId?._id,
        vehicleNumber: qr.vehicleId?.vehicleNumber,
        eventType: 'PLATE_FAILED',
        callerPhone: cleanScanner,
        scannerPhone: cleanScanner,
        notes: `Entered: ${inputDigits}`,
        ipAddress,
        userAgent,
        device
      }).catch(() => {});

      return res.status(400).json({
        success: false,
        message: !isVehicleTag
          ? 'Incorrect 4-digit Security Tag PIN. Please check the physical tag.'
          : 'Incorrect last 4 digits of number plate. Please check the physical vehicle plate.'
      });
    }

    // Log Successful Verification
    ScanLog.create({
      qrId: qr._id,
      copyCode: qr.copyCode,
      productId: qr.productId,
      publicToken: token,
      userId: qr.userId?._id,
      vehicleId: qr.vehicleId?._id,
      vehicleNumber: qr.vehicleId?.vehicleNumber,
      eventType: 'PLATE_VERIFIED',
      callerPhone: cleanScanner,
      scannerPhone: cleanScanner,
      ipAddress,
      userAgent,
      device
    }).catch(() => {});

    const wallet = await QuotaWallet.findOne({ qrId: qr._id });
    const canCall = wallet ? wallet.callBalance > 0 : false;
    const canMessage = wallet ? wallet.messageBalance > 0 : false;

    const systemSettings = await SystemSetting.findOne() || {};

    res.json({
      success: true,
      verified: true,
      vehicle: {
        vehicleName: qr.vehicleId?.vehicleName,
        vehicleBrand: qr.vehicleId?.vehicleBrand,
        vehicleModel: qr.vehicleId?.vehicleModel,
        vehicleNumber: qr.vehicleId?.vehicleNumber,
        itemName: qr.vehicleId?.itemName || qr.vehicleId?.vehicleName,
        itemType: qr.vehicleId?.itemType || qr.vehicleId?.vehicleBrand,
        isVehicle: isVehicleTag
      },
      canCall,
      canMessage,
      settings: {
        pushCooldown: systemSettings.pushNotificationCooldownSeconds || 30,
        callCooldown: systemSettings.callCooldownSeconds || 60,
        messageCooldown: systemSettings.messageCooldownSeconds || 30,
        sosCooldown: systemSettings.sosCooldownSeconds || 60
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};


// Helper to find eligible physical order matching the purchase mobile number and product category
const findEligiblePhysicalOrder = async (cleanPhone, expectedQrFor) => {
  const normExpected = (expectedQrFor || 'Car').trim().toLowerCase();
  const phonePattern = cleanPhone.length >= 8 ? cleanPhone.slice(-8) : cleanPhone;

  // 1. Find all orders placed by this phone number (exact or suffix match) that are not cancelled or returned
  const allOrdersForPhone = await Order.find({
    $and: [
      {
        $or: [
          { customerPhone: cleanPhone },
          { customerPhone: { $regex: phonePattern } },
          { activationPhone: cleanPhone },
          { activationPhone: { $regex: phonePattern } },
          { activationPhones: cleanPhone },
          { activationPhones: { $regex: phonePattern } }
        ]
      },
      { deliveryStatus: { $nin: ['CANCELLED', 'RETURNED'] } }
    ]
  }).sort({ createdAt: -1 });

  if (!allOrdersForPhone || allOrdersForPhone.length === 0) {
    return {
      order: null,
      status: 'NOT_FOUND',
      message: `❌ Eligible Order Not Found: No pending order found for [${expectedQrFor}] QR Kit on mobile number +91 ${cleanPhone}. Please check your registered purchase mobile number or order from the website.`
    };
  }

  // 2. Filter for matching category (case-insensitive)
  const matchingCatOrders = allOrdersForPhone.filter(
    (o) => (o.qrFor || 'Car').trim().toLowerCase() === normExpected
  );

  if (matchingCatOrders.length === 0) {
    return {
      order: null,
      status: 'MISMATCH_CATEGORY',
      message: `❌ Category Mismatch: No pending order found for [${expectedQrFor}] QR Kit on mobile number +91 ${cleanPhone}. Please check your registered purchase mobile number.`
    };
  }

  // 3. Find first order with unclaimed kit quantity
  for (const ord of matchingCatOrders) {
    const totalQty = Math.max(1, ord.quantity || 1);
    const claimed = ord.claimedCount || 0;
    if (claimed < totalQty) {
      return { order: ord, status: 'MATCH' };
    }
  }

  // 4. If all matching orders are fully claimed
  return {
    order: null,
    status: 'ALREADY_CLAIMED',
    message: `❌ Order Already Claimed: The [${expectedQrFor}] QR Kit order for mobile number +91 ${cleanPhone} has already been activated.`
  };
};

export const registerQR = async (req, res) => {
  try {
    const { token } = req.params;
    const {
      name,
      phone,
            gender,
      address,
      city,
      state,
      pincode,
      landmark,
      password,
      vehicleName,
      vehicleBrand,
      vehicleNumber,
      emergencyContacts
    } = req.body;

    const qr = await QRCode.findOne({ publicToken: token });
    if (!qr) {
      return res.status(404).json({ success: false, message: 'Invalid QR Code' });
    }

    if (qr.status === 'ACTIVE') {
      return res.status(400).json({
        success: false,
        message: 'This QR is already registered and active.'
      });
    }

    const isNonVehicle = qr.isVehicle === false;

    // Field Validation based on Vehicle vs Non-Vehicle
    if (isNonVehicle) {
      const cleanItemName = (req.body.itemName || vehicleName || '').trim();
      if (!name || !phone || !cleanItemName) {
        return res.status(400).json({
          success: false,
          message: 'Full Name, Phone number, and Item / Tag Title are required'
        });
      }
      const inputPin = String(req.body.securityCode || '').trim();
      const actualLast4 = (qr.productId || '').replace(/\D/g, '').padStart(4, '0').slice(-4);
      if (inputPin !== actualLast4) {
        return res.status(400).json({
          success: false,
          message: 'Invalid Tag ID digits. Please enter the last 4 digits of your Tag ID.'
        });
      }
    } else {
      if (!name || !phone || !vehicleNumber || !vehicleName || !vehicleBrand) {
        return res.status(400).json({
          success: false,
          message: 'Name, Phone, Vehicle Name, Brand and Vehicle Number are required'
        });
      }
    }

    // Validate at least 1 primary emergency contact
    const validEmergencyContacts = Array.isArray(emergencyContacts)
      ? emergencyContacts.filter(c => c && c.number && String(c.number).trim().replace(/\D/g, '').length >= 10)
      : [];

    if (validEmergencyContacts.length < 1) {
      return res.status(400).json({
        success: false,
        message: 'At least 1 primary emergency contact is required for registration'
      });
    }

    const formattedEmergencyContacts = validEmergencyContacts.map((c, idx) => ({
      name: (c.name || `Emergency Contact ${idx + 1}`).trim(),
      number: String(c.number).trim().replace(/\D/g, '').slice(-10)
    }));

    const isDigitalQR = qr.qrType === 'DIGITAL' || qr.batchId === 'STORE-DIGITAL';
    const expectedQrFor = qr.qrFor || qr.qrType || 'Car';
    const cleanPhone = (phone || '').trim().replace(/\D/g, '').slice(-10);

    let matchingOrder = null;
    let orderOwnerUser = null;

    if (isDigitalQR) {
      // Find and update the specific Digital Order for this QR kit
      matchingOrder = await Order.findOne({
        $or: [
          { allocatedQRIds: qr._id },
          { claimedProductId: qr.productId }
        ],
        productType: 'DIGITAL'
      }).sort({ createdAt: 1 });

      if (matchingOrder) {
        orderOwnerUser = await User.findById(matchingOrder.userId);
      }
    } else {
      // Strictly verify that an unclaimed physical order exists for this activation mobile and category
      const findRes = await findEligiblePhysicalOrder(cleanPhone, expectedQrFor);
      if (findRes.status !== 'MATCH' || !findRes.order) {
        return res.status(400).json({
          success: false,
          message: findRes.message || `❌ QR Not Found: No eligible pending order found for this mobile number.`
        });
      }

      matchingOrder = findRes.order;
      orderOwnerUser = await User.findById(matchingOrder.userId);
    }

    // 1. Identify Buyer Account (the user who purchased the kit)
    const buyerUser = orderOwnerUser;

    // 2. Find or Create the QR End-User / Vehicle Owner Account (the recipient activating the QR)
    const cleanGender = (gender || 'MALE').toString().toUpperCase();
    let activationUser = await User.findOne({ phone: cleanPhone });
    if (!activationUser) {
      const defaultPassword = password || '123456';
      const hashedPassword = await bcrypt.hash(defaultPassword, 10);
      activationUser = await User.create({
        name,
        phone: cleanPhone,
                gender: cleanGender,
        address: address || 'N/A',
        city: city || '',
        state: state || '',
        pincode: pincode || '',
        landmark: landmark || '',
        password: hashedPassword,
        role: 'USER',
        userType: 'QR_USER',
        registeredVia: 'QR_SCAN_ACTIVATION'
      });
    } else {
      if (name) activationUser.name = name;
      activationUser.gender = cleanGender;
            if (address && address !== 'N/A') activationUser.address = address;
      if (city) activationUser.city = city;
      if (state) activationUser.state = state;
      if (pincode) activationUser.pincode = pincode;
      if (landmark) activationUser.landmark = landmark;
      await activationUser.save();
    }

    // 3. Create / Update Vehicle or Item Record under the QR User's Account (activationUser._id)
    let vehicle;
    if (isNonVehicle) {
      const cleanItemName = (req.body.itemName || vehicleName || `${qr.qrFor || 'Luggage'} Tag`).trim();
      const cleanItemType = (req.body.itemType || req.body.itemCategory || vehicleBrand || qr.qrFor || 'Item').trim();
      const itemIdentifier = qr.productId;

      vehicle = await Vehicle.findOne({ vehicleNumber: itemIdentifier });
      if (!vehicle) {
        vehicle = await Vehicle.create({
          userId: activationUser._id,
          isVehicle: false,
          itemName: cleanItemName,
          itemType: cleanItemType,
          vehicleName: cleanItemName,
          vehicleBrand: cleanItemType,
          vehicleModel: cleanItemType,
          vehicleNumber: itemIdentifier,
          emergencyContacts: formattedEmergencyContacts
        });
      } else {
        vehicle.isVehicle = false;
        vehicle.itemName = cleanItemName;
        vehicle.itemType = cleanItemType;
        vehicle.vehicleName = cleanItemName;
        vehicle.vehicleBrand = cleanItemType;
        vehicle.vehicleModel = cleanItemType;
        vehicle.emergencyContacts = formattedEmergencyContacts;
        vehicle.userId = activationUser._id;
        await vehicle.save();
      }
    } else {
      const cleanVehicleName = (vehicleName || req.body.vehicleModel || 'Standard Vehicle').trim();
      const cleanVehicleBrand = (vehicleBrand || 'Vehicle').trim();
      vehicle = await Vehicle.findOne({ vehicleNumber: vehicleNumber.toUpperCase().trim() });
      if (!vehicle) {
        vehicle = await Vehicle.create({
          userId: activationUser._id,
          isVehicle: true,
          vehicleName: cleanVehicleName,
          vehicleBrand: cleanVehicleBrand,
          vehicleModel: cleanVehicleName,
          vehicleNumber: vehicleNumber.toUpperCase().trim(),
          emergencyContacts: formattedEmergencyContacts
        });
      } else {
        vehicle.isVehicle = true;
        vehicle.vehicleName = cleanVehicleName;
        vehicle.vehicleBrand = cleanVehicleBrand;
        vehicle.vehicleModel = cleanVehicleName;
        vehicle.emergencyContacts = formattedEmergencyContacts;
        vehicle.userId = activationUser._id;
      }
    }

    // Determine quota & validity from this specific QR code batch configuration
    const initialCalls = qr.initialCalls || 10;
    const initialMessages = qr.initialMessages || 20;
    const validityDays = qr.validityDays || 365;
    const renewalAmount = qr.renewalAmount || 199;

    const now = new Date();
    const expiry = new Date(now.getTime() + validityDays * 24 * 60 * 60 * 1000);

    // 4. Find ALL sibling copies sharing this productId (e.g. SD005C1, SD005C2...)
    const siblingQRs = await QRCode.find({ productId: qr.productId });

    // 5. Activate ALL sibling copies with activationUser as active owner & buyerUser as purchaser
    await QRCode.updateMany(
      { productId: qr.productId },
      {
        userId: activationUser._id,
        buyerId: buyerUser ? buyerUser._id : activationUser._id,
        orderId: matchingOrder ? matchingOrder._id : null,
        vehicleId: vehicle._id,
        status: 'ACTIVE',
        activatedByName: name,
        activatedByPhone: cleanPhone,
        activationPhone: cleanPhone,
        activationDate: now,
        expiryDate: expiry
      }
    );

    // 6. Create Subscription and Initial Quota Wallet for each sibling copy under QR User Account
    for (const item of siblingQRs) {
      await Subscription.create({
        userId: activationUser._id,
        qrId: item._id,
        startDate: now,
        expiryDate: expiry,
        status: 'ACTIVE',
        renewalAmount: renewalAmount
      });

      await QuotaWallet.findOneAndUpdate(
        { qrId: item._id },
        {
          userId: activationUser._id,
          qrId: item._id,
          callBalance: initialCalls,
          messageBalance: initialMessages,
          totalCallsPurchased: initialCalls,
          totalMessagesPurchased: initialMessages
        },
        { upsert: true, new: true }
      );
    }

    // 7. Create Ledger Transactions for QR User Account
    await QuotaTransaction.create({
      userId: activationUser._id,
      qrId: qr._id,
      productId: qr.productId,
      type: 'CREDIT',
      category: 'CALL',
      quantity: initialCalls,
      balanceAfter: initialCalls,
      source: 'INITIAL_FREE',
      amountPaid: 0,
      performedBy: 'System (Kit Activation)',
      reason: 'Initial Starter Calling Quota (Included with Kit)'
    });

    await QuotaTransaction.create({
      userId: activationUser._id,
      qrId: qr._id,
      productId: qr.productId,
      type: 'CREDIT',
      category: 'MESSAGE',
      quantity: initialMessages,
      balanceAfter: initialMessages,
      source: 'INITIAL_FREE',
      amountPaid: 0,
      performedBy: 'System (Kit Activation)',
      reason: 'Initial Starter SMS Quota (Included with Kit)'
    });

    // 5. Claim unit slot in matching order
    if (matchingOrder) {
      matchingOrder.claimedActivationPhones = matchingOrder.claimedActivationPhones || [];
      matchingOrder.claimedActivationPhones.push(cleanPhone);
      matchingOrder.claimedCount = (matchingOrder.claimedCount || 0) + 1;
      
      if (matchingOrder.claimedCount >= (matchingOrder.quantity || 1)) {
        matchingOrder.isClaimed = true;
        matchingOrder.claimedAt = now;
      }
      matchingOrder.claimedProductId = qr.productId;
      matchingOrder.allocatedQRIds = [...(matchingOrder.allocatedQRIds || []), ...siblingQRs.map(q => q._id)];
      await matchingOrder.save();
    }

    // Record Audit Log for registration
    AuditLog.create({
      action: 'PUBLIC_QR_REGISTRATION',
      targetId: qr.productId,
      newValue: {
        buyerId: buyerUser ? buyerUser._id : null,
        buyerName: buyerUser ? buyerUser.name : null,
        activatedUserId: activationUser._id,
        activatedByName: name,
        activatedByPhone: cleanPhone,
        vehiclePlate: vehicle.vehicleNumber,
        vehicleName: vehicle.vehicleName,
        totalCopies: siblingQRs.length
      },
      ip: req.headers['x-forwarded-for'] || req.socket.remoteAddress || ''
    }).catch(() => {});

    // Generate token for auto-login as the activated QR user
    const jwtToken = jwt.sign({ id: activationUser._id }, process.env.JWT_SECRET || 'supersecretjwtkey_replace_in_prod', {
      expiresIn: '30d'
    });

    if (activationUser.email) {
      sendQRActivationEmail(
        activationUser.email,
        activationUser.name,
        vehicle.vehicleNumber || 'Item Registration',
        qr.publicToken
      ).catch(err => console.error('Failed to send QR activation email:', err));
    }

    res.status(201).json({
      success: true,
      message: `🎉 All ${siblingQRs.length} QR stickers (${qr.productId}) activated successfully!`,
      token: jwtToken,
      user: {
        id: activationUser._id,
        name: activationUser.name,
        phone: activationUser.phone,
        role: activationUser.role,
        userType: activationUser.userType
      },
      vehicle: {
        id: vehicle._id,
        vehicleName: vehicle.vehicleName,
        vehicleBrand: vehicle.vehicleBrand,
        vehicleNumber: vehicle.vehicleNumber
      },
      qr: {
        id: qr._id,
        productId: qr.productId,
        copyCode: qr.copyCode,
        totalCopiesActivated: siblingQRs.length,
        status: 'ACTIVE',
        activatedByName: name,
        activatedByPhone: cleanPhone,
        expiryDate: expiry
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const initiateCall = async (req, res) => {
  try {
    const { token } = req.params;
    const { callerPhone, scannerPhone, reason } = req.body;
    const cleanScanner = (callerPhone || scannerPhone || '').trim().replace(/\D/g, '').slice(-10);

    if (!cleanScanner || cleanScanner.length < 10) {
      return res.status(400).json({
        success: false,
        message: 'Valid 10-digit mobile number is required to initiate a masked call.'
      });
    }

    const qr = await QRCode.findOne({ publicToken: token }).populate('userId').populate('vehicleId');

    if (!qr || qr.status !== 'ACTIVE') {
      return res.status(400).json({ success: false, message: 'QR is not active' });
    }

    let ipAddress = req.headers['x-forwarded-for'] || req.socket.remoteAddress || '';
    if (ipAddress.includes(',')) ipAddress = ipAddress.split(',')[0].trim();
    
    const systemSettings = await SystemSetting.findOne();
    const cooldownSeconds = systemSettings?.callCooldownSeconds || 60;
    const rateLimitHours = systemSettings?.callRateLimitHours || 12;
    const rateLimitCount = systemSettings?.callRateLimitCount || 5;

    const ipRegex = new RegExp(`^${ipAddress}`);
    const identifierCondition = cleanScanner 
      ? { $or: [{ callerPhone: cleanScanner }, { scannerPhone: cleanScanner }, { ipAddress: ipRegex }] }
      : { ipAddress: ipRegex };

    // 1. Cooldown check
    const cooldownTime = new Date(Date.now() - cooldownSeconds * 1000);
    const recentScan = await ScanLog.findOne({
      qrId: qr._id,
      eventType: 'CALL_INITIATED',
      ...identifierCondition,
      createdAt: { $gte: cooldownTime }
    });

    if (recentScan) {
      return res.status(429).json({ success: false, message: `Please wait ${cooldownSeconds} seconds before initiating another call.` });
    }

    // 2. Rate limit check
    const rateLimitTime = new Date(Date.now() - rateLimitHours * 60 * 60 * 1000);
    const recentScanCount = await ScanLog.countDocuments({
      qrId: qr._id,
      eventType: 'CALL_INITIATED',
      ...identifierCondition,
      createdAt: { $gte: rateLimitTime }
    });

    if (recentScanCount >= rateLimitCount) {
      return res.status(429).json({ success: false, message: `You have reached the maximum limit of ${rateLimitCount} calls per ${rateLimitHours} hours.` });
    }

    // Check available wallet balance without deducting yet
    const wallet = await QuotaWallet.findOne({ qrId: qr._id });
    if (!wallet || wallet.callBalance <= 0) {
      return res.status(400).json({
        success: false,
        message: 'Owner has exhausted available Call Quota. Please try messaging or Emergency Alert.'
      });
    }

    const targetOwnerPhone = qr.userId?.phone || qr.activationPhone || '';
    if (!targetOwnerPhone || targetOwnerPhone.replace(/\D/g, '').length < 10) {
      return res.status(400).json({
        success: false,
        message: 'Owner contact number is not configured for this tag.'
      });
    }

    // Initiate Omixo AI Masked Call (Click-to-Call or PIN Connect)
    const callMode = (process.env.OMIXO_CALL_MODE || 'click_to_call').trim().toLowerCase();
    const tagLabel = qr.vehicleId?.vehicleNumber || qr.vehicleId?.itemName || qr.productId || token;
    let omixoResponse = null;

    try {
      if (callMode === 'pin_connect') {
        const defaultWebhookUrl = `${req.protocol}://${req.get('host')}/api/public/webhooks/omixo`;
        omixoResponse = await createOmixoMaskedSession({
          citizenPhone: cleanScanner,
          ownerPhone: targetOwnerPhone,
          purpose: `${tagLabel} - ${reason || 'Voice Call Inquiry'}`,
          timeLimit: 300,
          ttlMinutes: 15,
          maxUses: 1,
          webhookUrl: process.env.OMIXO_WEBHOOK_URL?.trim() || defaultWebhookUrl
        });
      } else {
        omixoResponse = await initiateOmixoMaskedCall({
          citizenPhone: cleanScanner,
          ownerPhone: targetOwnerPhone
        });
      }
    } catch (omixoErr) {
      console.error('Omixo call bridge error:', omixoErr.message);
    }

    const isOmixoSuccess = Boolean(omixoResponse && omixoResponse.success);

    if (!isOmixoSuccess) {
      const errorCode = omixoResponse?.errorCode || 'call_bridge_failed';
      const statusCode = errorCode === 'rate_limited' ? 429 : 500;
      console.error('[Omixo Call Failed]', {
        token,
        callMode,
        status: omixoResponse?.status,
        errorCode,
        error: omixoResponse?.error
      });
      return res.status(statusCode).json({
        success: false,
        errorCode,
        detail: omixoResponse?.error || omixoResponse?.message || 'Omixo call initiation failed',
        message: errorCode === 'rate_limited'
          ? 'Call service is temporarily busy. Please wait a moment and try again.'
          : 'Failed to initiate secure masked call. Please try again later or use the messaging feature.'
      });
    }

    // Atomic server-side quota deduction
    const updatedWallet = await QuotaWallet.findOneAndUpdate(
      { qrId: qr._id, callBalance: { $gt: 0 } },
      { $inc: { callBalance: -1, totalCallsUsed: 1 } },
      { new: true }
    );

    if (updatedWallet) {
      // Synchronize deducted balance across all sibling QR copies sharing same productId
      const siblingQRs = await QRCode.find({ productId: qr.productId });
      const siblingIds = siblingQRs.map(s => s._id);
      await QuotaWallet.updateMany(
        { qrId: { $in: siblingIds } },
        { callBalance: updatedWallet.callBalance, totalCallsUsed: updatedWallet.totalCallsUsed }
      );

      // Log Quota Ledger
      await QuotaTransaction.create({
        userId: qr.userId?._id,
        qrId: qr._id,
        type: 'DEBIT',
        category: 'CALL',
        quantity: 1,
        balanceAfter: updatedWallet.callBalance,
        reason: omixoResponse.mode === 'PIN_CONNECT'
          ? 'Public Scan PIN Connect session created via Omixo'
          : 'Public Scan Voice Call connected via Omixo Bridge'
      });
    }

    const userAgent = req.headers['user-agent'] || '';
    const device = /mobile/i.test(userAgent) ? 'Mobile' : 'Desktop';
    const refId = omixoResponse.callId || omixoResponse.sessionId || 'N/A';

    await ScanLog.create({
      qrId: qr._id,
      copyCode: qr.copyCode,
      productId: qr.productId,
      publicToken: token,
      userId: qr.userId?._id,
      vehicleId: qr.vehicleId?._id,
      vehicleNumber: qr.vehicleId?.vehicleNumber,
      eventType: 'CALL_INITIATED',
      callerPhone: cleanScanner,
      scannerPhone: cleanScanner,
      reason: reason || 'Voice Call Inquiry',
      notes: omixoResponse.mode === 'PIN_CONNECT'
        ? `PIN Connect session from (+91 ${cleanScanner}) to Owner (+91 ${targetOwnerPhone}) | Reason: ${reason || 'Vehicle Inquiry'} (Omixo Session: ${refId})`
        : `Call from (+91 ${cleanScanner}) to Owner (+91 ${targetOwnerPhone}) | Reason: ${reason || 'Vehicle Inquiry'} (Omixo Call ID: ${refId})`,
      callProvider: 'OMIXO',
      callId: omixoResponse.callId || undefined,
      maskedSessionId: omixoResponse.sessionId || undefined,
      virtualNumber: omixoResponse.callerId || undefined,
      callStatus: omixoResponse.mode === 'PIN_CONNECT' ? 'session_created' : 'initiated',
      ipAddress,
      userAgent,
      device
    });

    // Create In-App Notification for Owner
    if (qr.userId?._id) {
      await Notification.create({
        userId: qr.userId._id,
        title: `📞 Incoming Call Alert: ${tagLabel}`,
        message: `Voice call initiated for: ${reason || 'Inquiry'}`,
        type: 'CALL_ALERT',
        qrId: qr._id,
        vehicleNumber: qr.vehicleId?.vehicleNumber,
        metadata: {
          reason,
          token,
          provider: 'OMIXO',
          mode: omixoResponse.mode,
          callId: omixoResponse.callId || null,
          sessionId: omixoResponse.sessionId || null
        }
      });
    }

    const responseMessage = omixoResponse.mode === 'PIN_CONNECT'
      ? `📞 Secure PIN Ready! Dial ${omixoResponse.callerId || 'the masked number'} and enter PIN ${omixoResponse.pin} to speak with the owner.`
      : '📞 Masked Call Initiated! Omixo is connecting your phone. Please answer the incoming call to speak with the owner securely.';

    res.json({
      success: true,
      masked: true,
      provider: 'OMIXO',
      mode: omixoResponse.mode,
      callId: omixoResponse.callId || null,
      callSid: omixoResponse.callId || omixoResponse.sessionId || null,
      callerId: omixoResponse.callerId || null,
      virtualNumber: omixoResponse.callerId || null,
      sessionId: omixoResponse.sessionId || null,
      pin: omixoResponse.pin || null,
      dialNumber: omixoResponse.callerId || null,
      expiresAt: omixoResponse.expiresAt || null,
      message: responseMessage,
      cooldownSeconds: cooldownSeconds,
      remainingCalls: updatedWallet ? updatedWallet.callBalance : wallet.callBalance
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const handleOmixoWebhook = async (req, res) => {
  try {
    const signatureHeader = req.headers['x-omixo-signature'];
    const eventHeader = req.headers['x-omixo-event'];
    const hasSigningSecret = Boolean((process.env.OMIXO_WEBHOOK_SECRET || '').trim());

    if (hasSigningSecret && (signatureHeader || eventHeader)) {
      const isValid = verifyOmixoWebhookSignature({
        rawBody: req.rawBody,
        signatureHeader
      });
      if (!isValid) {
        return res.status(401).json({ ok: false, error: 'invalid_signature', message: 'Invalid X-Omixo-Signature.' });
      }
    }

    const body = req.body || {};
    const eventName = String(eventHeader || body.event || '').trim();
    const payload = (body.data && typeof body.data === 'object' && !Array.isArray(body.data))
      ? { ...body, ...body.data }
      : body;

    const callId = payload.call_id || payload.uuid || null;
    const sessionId = payload.session_id != null ? String(payload.session_id) : null;
    const cdrId = payload.cdr_id != null ? String(payload.cdr_id) : null;

    let scanLog = null;

    if (callId) {
      scanLog = await ScanLog.findOne({
        eventType: 'CALL_INITIATED',
        callId: String(callId)
      }).sort({ createdAt: -1 });
    }

    if (!scanLog && sessionId) {
      scanLog = await ScanLog.findOne({
        eventType: 'CALL_INITIATED',
        maskedSessionId: sessionId
      }).sort({ createdAt: -1 });
    }

    // Fallback: match a recent Omixo call initiated in the last 2 hours by caller/callee phone
    if (!scanLog) {
      const candidatePhones = [
        extractLast10Digits(payload.caller),
        extractLast10Digits(payload.caller_id_number),
        extractLast10Digits(payload.from),
        extractLast10Digits(payload.owner_number),
        extractLast10Digits(payload.bridged_to),
        extractLast10Digits(payload.call_to_number),
        extractLast10Digits(payload.to)
      ].filter(Boolean);

      if (candidatePhones.length > 0) {
        const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
        scanLog = await ScanLog.findOne({
          eventType: 'CALL_INITIATED',
          callProvider: 'OMIXO',
          createdAt: { $gte: twoHoursAgo },
          $or: [
            { callerPhone: { $in: candidatePhones } },
            { scannerPhone: { $in: candidatePhones } }
          ]
        }).sort({ createdAt: -1 });
      }
    }

    if (scanLog) {
      const rawStatus = payload.call_status || payload.disposition || (
        eventName === 'call_connected' ? 'connected'
          : eventName === 'call.missed' ? 'missed'
          : (eventName === 'call_completed' || eventName === 'call.completed') ? 'completed'
          : ''
      );
      const normalizedStatus = rawStatus
        ? String(rawStatus).trim().toLowerCase().replace(/\s+/g, '_')
        : scanLog.callStatus;

      const durationCandidate = payload.billsec ?? payload.duration;
      const durationSec = durationCandidate !== undefined && durationCandidate !== null && !Number.isNaN(Number(durationCandidate))
        ? Number(durationCandidate)
        : undefined;

      scanLog.callProvider = 'OMIXO';
      if (callId && !scanLog.callId) scanLog.callId = String(callId);
      if (sessionId && !scanLog.maskedSessionId) scanLog.maskedSessionId = sessionId;
      if (cdrId) scanLog.cdrId = cdrId;
      if (normalizedStatus) scanLog.callStatus = normalizedStatus;
      if (durationSec !== undefined) scanLog.callDurationSeconds = durationSec;
      if (payload.recording_url) scanLog.recordingUrl = String(payload.recording_url).trim();

      scanLog.callMetadata = {
        ...(scanLog.callMetadata || {}),
        lastEvent: eventName || scanLog.callMetadata?.lastEvent,
        disposition: payload.disposition || payload.call_status || scanLog.callMetadata?.disposition,
        hangupCause: payload.hangup_cause || scanLog.callMetadata?.hangupCause,
        cost: payload.cost !== undefined ? payload.cost : scanLog.callMetadata?.cost,
        startStamp: payload.start_stamp || payload.at || scanLog.callMetadata?.startStamp,
        answerStamp: payload.answer_stamp || scanLog.callMetadata?.answerStamp,
        endStamp: payload.end_stamp || scanLog.callMetadata?.endStamp,
        updatedAt: new Date().toISOString()
      };

      const statusLabel = (payload.disposition || normalizedStatus || eventName || 'UPDATED').toString().toUpperCase();
      const durationSuffix = durationSec !== undefined ? ` (${durationSec}s)` : '';
      const baseNotes = (scanLog.notes || '').replace(/\s*\|\s*Omixo Status:.*$/, '');
      scanLog.notes = `${baseNotes} | Omixo Status: ${statusLabel}${durationSuffix}`.trim();

      await scanLog.save();
    }

    return res.status(200).json({
      ok: true,
      received: true,
      event: eventName || 'unknown',
      matched: Boolean(scanLog)
    });
  } catch (error) {
    console.error('Omixo Webhook Error:', error);
    return res.status(500).json({ ok: false, message: error.message });
  }
};

export const initiateMessage = async (req, res) => {
  try {
    const { token } = req.params;
    const { messageText, callerPhone, scannerPhone, reason } = req.body;
    const cleanScanner = (callerPhone || scannerPhone || '').trim().replace(/\D/g, '').slice(-10);
    const cleanMsgText = (messageText || reason || 'Message Alert').trim();

    const qr = await QRCode.findOne({ publicToken: token }).populate('userId').populate('vehicleId');

    if (!qr || qr.status !== 'ACTIVE') {
      return res.status(400).json({ success: false, message: 'QR is not active' });
    }

    let ipAddress = req.headers['x-forwarded-for'] || req.socket.remoteAddress || '';
    if (ipAddress.includes(',')) ipAddress = ipAddress.split(',')[0].trim();
    
    const systemSettings = await SystemSetting.findOne();
    const cooldownSeconds = systemSettings?.messageCooldownSeconds || 30;
    const rateLimitHours = systemSettings?.messageRateLimitHours || 12;
    const rateLimitCount = systemSettings?.messageRateLimitCount || 10;

    const ipRegex = new RegExp(`^${ipAddress}`);
    const identifierCondition = cleanScanner 
      ? { $or: [{ callerPhone: cleanScanner }, { scannerPhone: cleanScanner }, { ipAddress: ipRegex }] }
      : { ipAddress: ipRegex };

    // 1. Cooldown check
    const cooldownTime = new Date(Date.now() - cooldownSeconds * 1000);
    const recentScan = await ScanLog.findOne({
      qrId: qr._id,
      eventType: 'WHATSAPP_INITIATED',
      ...identifierCondition,
      createdAt: { $gte: cooldownTime }
    });

    if (recentScan) {
      return res.status(429).json({ success: false, message: `Please wait ${cooldownSeconds} seconds before sending another message.` });
    }

    // 2. Rate limit check
    const rateLimitTime = new Date(Date.now() - rateLimitHours * 60 * 60 * 1000);
    const recentScanCount = await ScanLog.countDocuments({
      qrId: qr._id,
      eventType: 'WHATSAPP_INITIATED',
      ...identifierCondition,
      createdAt: { $gte: rateLimitTime }
    });

    if (recentScanCount >= rateLimitCount) {
      return res.status(429).json({ success: false, message: `You have reached the maximum limit of ${rateLimitCount} messages per ${rateLimitHours} hours.` });
    }

    // Atomic server-side quota deduction
    const wallet = await QuotaWallet.findOneAndUpdate(
      { qrId: qr._id, messageBalance: { $gt: 0 } },
      { $inc: { messageBalance: -1, totalMessagesUsed: 1 } },
      { new: true }
    );

    if (!wallet) {
      return res.status(400).json({
        success: false,
        message: 'Owner has exhausted available Message Quota.'
      });
    }

    // Synchronize deducted message balance across all sibling QR copies
    const siblingQRs = await QRCode.find({ productId: qr.productId });
    const siblingIds = siblingQRs.map(s => s._id);
    await QuotaWallet.updateMany(
      { qrId: { $in: siblingIds } },
      { messageBalance: wallet.messageBalance, totalMessagesUsed: wallet.totalMessagesUsed }
    );

    // Log Quota Ledger
    await QuotaTransaction.create({
      userId: qr.userId?._id,
      qrId: qr._id,
      type: 'DEBIT',
      category: 'MESSAGE',
      quantity: 1,
      balanceAfter: wallet.messageBalance,
      reason: 'Public Scan SMS/WhatsApp Notification sent'
    });

    // Log Scan Event
    const userAgent = req.headers['user-agent'] || '';
    const device = /mobile/i.test(userAgent) ? 'Mobile' : 'Desktop';
    const targetOwnerPhone = qr.userId?.phone || '';

    await ScanLog.create({
      qrId: qr._id,
      copyCode: qr.copyCode,
      productId: qr.productId,
      publicToken: token,
      userId: qr.userId?._id,
      vehicleId: qr.vehicleId?._id,
      vehicleNumber: qr.vehicleId?.vehicleNumber,
      eventType: 'WHATSAPP_INITIATED',
      callerPhone: cleanScanner,
      scannerPhone: cleanScanner,
      reason: cleanMsgText,
      message: cleanMsgText,
      notes: `Message from (+91 ${cleanScanner || 'Unknown'}) to Owner (+91 ${targetOwnerPhone}) | Reason: ${cleanMsgText}`,
      ipAddress,
      userAgent,
      device
    });

    // Create In-App Notification for Owner
    if (qr.userId?._id) {
      const tagLabel = qr.vehicleId?.vehicleNumber || qr.vehicleId?.itemName || qr.productId || 'Tag';
      await Notification.create({
        userId: qr.userId._id,
        title: `💬 Message Alert: ${tagLabel}`,
        message: `Message sent: ${cleanMsgText}`,
        type: 'MESSAGE_ALERT',
        qrId: qr._id,
        vehicleNumber: qr.vehicleId?.vehicleNumber,
        metadata: { reason: cleanMsgText, messageText: cleanMsgText, token }
      });
    }

    res.json({
      success: true,
      message: 'Message notification sent directly to owner.',
      cooldownSeconds: cooldownSeconds,
      remainingMessages: wallet.messageBalance
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const sendPushNotification = async (req, res) => {
  try {
    const { token } = req.params;
    const { messageText, callerPhone, scannerPhone, reason } = req.body;
    const cleanScanner = (callerPhone || scannerPhone || '').trim().replace(/\D/g, '').slice(-10);

    const qr = await QRCode.findOne({ publicToken: token })
      .populate('userId')
      .populate('vehicleId');

    if (!qr || qr.status !== 'ACTIVE') {
      return res.status(400).json({ success: false, message: 'QR is not active' });
    }

    let ipAddress = req.headers['x-forwarded-for'] || req.socket.remoteAddress || '';
    if (ipAddress.includes(',')) {
      ipAddress = ipAddress.split(',')[0].trim();
    }
    const userAgent = req.headers['user-agent'] || '';
    const device = /mobile/i.test(userAgent) ? 'Mobile' : 'Desktop';

    const systemSettings = await SystemSetting.findOne();
    const cooldownSeconds = systemSettings?.pushNotificationCooldownSeconds || 30;
    const rateLimitHours = systemSettings?.pushNotificationRateLimitHours || 12;
    const rateLimitCount = systemSettings?.pushNotificationRateLimitCount || 10;

    const ipRegex = new RegExp(`^${ipAddress}`);
    const identifierCondition = cleanScanner 
      ? { $or: [{ callerPhone: cleanScanner }, { scannerPhone: cleanScanner }, { ipAddress: ipRegex }] }
      : { ipAddress: ipRegex };

    // 1. Cooldown check
    const cooldownTime = new Date(Date.now() - cooldownSeconds * 1000);
    const recentScan = await ScanLog.findOne({
      qrId: qr._id,
      eventType: 'PUSH_NOTIFICATION',
      ...identifierCondition,
      createdAt: { $gte: cooldownTime }
    });

    if (recentScan) {
      return res.status(429).json({ success: false, message: `Please wait ${cooldownSeconds} seconds before sending another push notification.` });
    }

    // 2. Rate limit check
    const rateLimitTime = new Date(Date.now() - rateLimitHours * 60 * 60 * 1000);
    const scanCount = await ScanLog.countDocuments({
      qrId: qr._id,
      eventType: 'PUSH_NOTIFICATION',
      ...identifierCondition,
      createdAt: { $gte: rateLimitTime }
    });

    if (scanCount >= rateLimitCount) {
      return res.status(429).json({ success: false, message: `You have reached the maximum limit of ${rateLimitCount} push notifications per ${rateLimitHours} hours for this vehicle.` });
    }

    const targetOwnerPhone = qr.userId?.phone || '';

    // 3. Create Scan Log
    await ScanLog.create({
      qrId: qr._id,
      copyCode: qr.copyCode,
      productId: qr.productId,
      publicToken: token,
      userId: qr.userId?._id,
      vehicleId: qr.vehicleId?._id,
      vehicleNumber: qr.vehicleId?.vehicleNumber,
      eventType: 'PUSH_NOTIFICATION',
      callerPhone: cleanScanner,
      scannerPhone: cleanScanner,
      reason: reason || 'In-App Push Alert',
      message: messageText,
      notes: `Push Alert from (+91 ${cleanScanner || 'Unknown'}) to Owner (+91 ${targetOwnerPhone}) | Reason: ${messageText || reason || 'Vehicle Alert'}`,
      ipAddress,
      userAgent,
      device
    });

    // 2. Create In-App & Push Notification
    const cleanAlertMessage = messageText || reason || 'Vehicle Alert';
    const tagName = qr.vehicleId?.vehicleNumber || qr.vehicleId?.itemName || qr.vehicleId?.vehicleName || qr.qrFor || 'Vehicle/Item';

    if (qr.userId?._id) {
      await Notification.create({
        userId: qr.userId._id,
        title: `🔔 Alert for: ${tagName}`,
        message: cleanAlertMessage,
        type: 'MESSAGE_ALERT',
        qrId: qr._id,
        vehicleNumber: qr.vehicleId?.vehicleNumber,
        metadata: { 
          reason, 
          messageText: cleanAlertMessage, 
          token,
          qrType: qr.qrFor || 'Vehicle',
          tagName: tagName
        }
      });

      sendFCMNotificationToUser(qr.userId._id, {
        title: `🔔 Alert for: ${tagName}`,
        body: cleanAlertMessage,
        data: { 
          reason, 
          messageText: cleanAlertMessage, 
          token, 
          type: 'PUSH_NOTIFICATION',
          qrType: qr.qrFor || 'Vehicle',
          tagName: tagName
        }
      }).catch(() => {});
    }

    res.json({
      success: true,
      message: '🎉 Push notification and in-app alert sent successfully to the vehicle owner!',
      cooldownSeconds: cooldownSeconds
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const triggerEmergency = async (req, res) => {
  try {
    const { token } = req.params;
    const { latitude, longitude, mapsLink, callerPhone, scannerPhone, reason } = req.body;
    const cleanScanner = (callerPhone || scannerPhone || '').trim().replace(/\D/g, '').slice(-10);

    const qr = await QRCode.findOne({ publicToken: token })
      .populate('userId')
      .populate('vehicleId');

    if (!qr) {
      return res.status(404).json({ success: false, message: 'Invalid QR' });
    }

    let ipAddress = req.headers['x-forwarded-for'] || req.socket.remoteAddress || '';
    if (ipAddress.includes(',')) ipAddress = ipAddress.split(',')[0].trim();
    
    const systemSettings = await SystemSetting.findOne();
    const cooldownSeconds = systemSettings?.sosCooldownSeconds || 60;
    const rateLimitHours = systemSettings?.sosRateLimitHours || 12;
    const rateLimitCount = systemSettings?.sosRateLimitCount || 3;

    const ipRegex = new RegExp(`^${ipAddress}`);
    const identifierCondition = cleanScanner 
      ? { $or: [{ callerPhone: cleanScanner }, { scannerPhone: cleanScanner }, { ipAddress: ipRegex }] }
      : { ipAddress: ipRegex };

    // 1. Cooldown check
    const cooldownTime = new Date(Date.now() - cooldownSeconds * 1000);
    const recentSos = await EmergencyAlert.findOne({
      qrId: qr._id,
      ...identifierCondition,
      createdAt: { $gte: cooldownTime }
    });

    if (recentSos) {
      return res.status(429).json({ success: false, message: `Please wait ${cooldownSeconds} seconds before initiating another SOS.` });
    }

    // 2. Rate limit check
    const rateLimitTime = new Date(Date.now() - rateLimitHours * 60 * 60 * 1000);
    const recentSosCount = await EmergencyAlert.countDocuments({
      qrId: qr._id,
      ...identifierCondition,
      createdAt: { $gte: rateLimitTime }
    });

    if (recentSosCount >= rateLimitCount) {
      return res.status(429).json({ success: false, message: `SOS limit of ${rateLimitCount} reached for the last ${rateLimitHours} hours.` });
    }

    const contacts = qr.vehicleId?.emergencyContacts || [];
    const generatedMapsLink = mapsLink || (latitude && longitude ? `https://maps.google.com/?q=${latitude},${longitude}` : null);

    const alert = await EmergencyAlert.create({
      qrId: qr._id,
      vehicleId: qr.vehicleId?._id,
      userId: qr.userId?._id,
      publicToken: token,
      vehicleNumber: qr.vehicleId?.vehicleNumber || 'N/A',
      ownerName: qr.userId?.name || 'N/A',
      callerPhone: cleanScanner,
      scannerPhone: cleanScanner,
      ip: req.ip || 'Unknown',
      device: req.headers['user-agent'] || 'Mobile Device',
      reason: reason || 'Emergency Alert',
      location: {
        latitude: latitude || null,
        longitude: longitude || null,
        mapsLink: generatedMapsLink
      },
      notifiedContacts: contacts
    });

    // Log Scan Event
    const userAgent = req.headers['user-agent'] || '';
    const device = /mobile/i.test(userAgent) ? 'Mobile' : 'Desktop';
    ScanLog.create({
      qrId: qr._id,
      copyCode: qr.copyCode,
      productId: qr.productId,
      publicToken: token,
      userId: qr.userId?._id,
      vehicleId: qr.vehicleId?._id,
      vehicleNumber: qr.vehicleId?.vehicleNumber,
      eventType: 'EMERGENCY_SOS',
      callerPhone: cleanScanner,
      scannerPhone: cleanScanner,
      reason: reason || 'Emergency SOS Triggered',
      notes: `🚨 Emergency SOS Triggered by ${cleanScanner ? '+91 ' + cleanScanner : 'Public Scanner'}`,
      ipAddress,
      userAgent,
      device
    }).catch(() => {});

    // Create In-App & Push Notification
    const tagName = qr.vehicleId?.vehicleNumber || qr.vehicleId?.itemName || qr.vehicleId?.vehicleName || qr.qrFor || 'Vehicle/Item';

    if (qr.userId?._id) {
      Notification.create({
        userId: qr.userId._id,
        title: `🚨 SOS EMERGENCY: ${tagName}`,
        message: `Emergency SOS triggered. GPS Location dispatched to emergency contacts.`,
        type: 'EMERGENCY_ALERT',
        qrId: qr._id,
        vehicleNumber: qr.vehicleId?.vehicleNumber,
        metadata: { 
          latitude, 
          longitude, 
          mapsLink: generatedMapsLink, 
          token,
          qrType: qr.qrFor || 'Vehicle',
          tagName: tagName
        }
      }).catch(() => {});

      sendFCMNotificationToUser(qr.userId._id, {
        title: `🚨 SOS EMERGENCY: ${tagName}`,
        body: `Emergency SOS triggered. GPS Location dispatched to emergency contacts.`,
        data: { 
          latitude: String(latitude || ''), 
          longitude: String(longitude || ''), 
          mapsLink: generatedMapsLink || '', 
          token, 
          type: 'EMERGENCY_ALERT',
          qrType: qr.qrFor || 'Vehicle',
          tagName: tagName
        }
      }).catch(() => {});
    }

    const locationText = generatedMapsLink ? `%0A📍 Live Incident Location: ${encodeURIComponent(generatedMapsLink)}` : '';
    const alertMessage = `🚨 *SAFE DRIVE EMERGENCY ALERT* 🚨%0A%0AVehicle Plate: *${qr.vehicleId?.vehicleNumber}*%0AOwner: *${qr.userId?.name}*%0AStatus: Emergency Alert Triggered via Vehicle QR Scan!${locationText}%0A%0APlease respond or contact immediately.`;

    const formattedContacts = contacts.map(c => {
      const cleanPhone = c.number.replace(/\D/g, '').slice(-10);
      return {
        name: c.name,
        number: c.number,
        whatsappLink: `https://wa.me/91${cleanPhone}?text=${alertMessage}`
      };
    });

    res.json({
      success: true,
      message: '🚨 Emergency alert logged! Live GPS location dispatched.',
      alertId: alert._id,
      mapsLink: generatedMapsLink,
      emergencyContacts: formattedContacts
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * FIRST-TIME PHYSICAL QR STICKER CLAIM & VERIFICATION
 */
export const claimPhysicalQR = async (req, res) => {
  try {
    const { token } = req.params;
    const { emailOrPhone } = req.body;

    if (!emailOrPhone) {
      return res.status(400).json({ success: false, message: 'Please enter your order email or phone number.' });
    }

    const cleanInput = emailOrPhone.trim().toLowerCase();
    const cleanPhone = emailOrPhone.trim().replace(/\D/g, '').slice(-10);

    const qr = await QRCode.findOne({ publicToken: token });
    if (!qr) {
      return res.status(404).json({ success: false, message: 'Invalid or unknown QR code scanned.' });
    }

    if (qr.status === 'ACTIVE') {
      return res.status(400).json({ success: false, message: 'This QR code is already registered and active.' });
    }

    const qrCategory = qr.qrFor || qr.qrType || 'Car';

    // Strictly find eligible physical order matching this exact QR category and activation phone
    const findRes = await findEligiblePhysicalOrder(cleanPhone, qrCategory);
    if (findRes.status !== 'MATCH' || !findRes.order) {
      return res.status(400).json({
        success: false,
        message: findRes.message || `❌ No eligible physical order found for [${qrCategory}] with activation mobile number +91 ${cleanPhone}.`
      });
    }

    const order = findRes.order;
    const user = await User.findById(order.userId);
    if (!user) {
      return res.status(404).json({ success: false, message: 'Account not found for this order.' });
    }

    // Find all sibling QR stickers sharing the same productId (e.g. SD007C1 and SD007C2)
    const targetProductId = qr.productId;
    const siblingQRs = await QRCode.find({ productId: targetProductId });

    await QRCode.updateMany(
      { productId: targetProductId },
      {
        status: 'SOLD',
        userId: user._id,
        initialCalls: order.metadata?.initialCalls || 10,
        initialMessages: order.metadata?.initialMessages || 20,
        validityDays: order.metadata?.validityDays || 365,
        renewalAmount: order.metadata?.renewalAmount || 199
      }
    );

    // Mark unit slot in order as claimed
    order.claimedActivationPhones = order.claimedActivationPhones || [];
    order.claimedActivationPhones.push(cleanPhone);
    order.claimedCount = (order.claimedCount || 0) + 1;
    if (order.claimedCount >= (order.quantity || 1)) {
      order.isClaimed = true;
      order.claimedAt = new Date();
    }
    order.claimedProductId = targetProductId;
    order.allocatedQRIds = [...(order.allocatedQRIds || []), ...siblingQRs.map(q => q._id)];
    await order.save();

    res.json({
      success: true,
      verified: true,
      user: {
        _id: user._id,
        name: user.name,
        phone: user.phone,
        email: user.email,
        address: user.address
      },
      qr: {
        productId: qr.productId,
        copyCode: qr.copyCode,
        qrFor: qr.qrFor || 'Car'
      },
      message: '🎉 Order verified! This QR kit is now linked to your account. Please complete your vehicle details to activate.'
    });
  } catch (error) {
    console.error('Claim QR error:', error);
    res.status(500).json({ success: false, message: error.message || 'Error claiming physical QR kit.' });
  }
};

/**
 * Send OTP for First-Time QR Activation
 * Works for any 10-digit mobile number with fixed test OTP (123456)
 * Strictly verifies physical order category if QR token is provided
 */
export const sendActivationOTP = async (req, res) => {
  try {
    const { phone, token, qrFor } = req.body;
    const cleanPhone = (phone || '').trim().replace(/\D/g, '').slice(-10);

    if (!cleanPhone || cleanPhone.length < 10) {
      return res.status(400).json({ success: false, message: 'Please provide a valid 10-digit mobile number' });
    }

    // If QR token is passed, validate whether this phone is eligible for this QR sticker
    if (token) {
      const qr = await QRCode.findOne({ publicToken: token });
      if (qr && ['GENERATED', 'IN STOCK', 'SOLD'].includes(qr.status)) {
        const expectedCategory = qr.qrFor || qrFor || 'Car';

        const findRes = await findEligiblePhysicalOrder(cleanPhone, expectedCategory);
        if (findRes.status !== 'MATCH') {
          return res.status(400).json({
            success: false,
            message: findRes.message || `❌ No pending order found for [${expectedCategory}] on activation mobile number +91 ${cleanPhone}.`
          });
        }
      }
    }

    // Check if user exists in database or matching order
    let existingUser = await User.findOne({
      $or: [
        { phone: cleanPhone },
        { phone: `+91${cleanPhone}` },
        { phone: `91${cleanPhone}` }
      ]
    });

    if (existingUser && existingUser.status === 'SUSPENDED') {
      return res.status(403).json({
        success: false,
        message: 'Account is suspended. Please contact administrator.'
      });
    }

    const phonePattern = cleanPhone.length >= 8 ? cleanPhone.slice(-8) : cleanPhone;
    const matchingOrder = await Order.findOne({
      $or: [
        { customerPhone: cleanPhone },
        { customerPhone: { $regex: phonePattern } },
        { activationPhone: cleanPhone },
        { activationPhone: { $regex: phonePattern } },
        { activationPhones: cleanPhone },
        { activationPhones: { $regex: phonePattern } }
      ]
    }).sort({ createdAt: -1 });

    const resolvedName = existingUser?.name || matchingOrder?.customerName || '';
    const rawGender = existingUser?.gender || matchingOrder?.customerGender || matchingOrder?.gender || 'Male';
    let formattedGender = 'Male';
    if (rawGender) {
      const lower = rawGender.toString().toLowerCase();
      if (lower.startsWith('fem')) formattedGender = 'Female';
      else if (lower.startsWith('oth')) formattedGender = 'Other';
      else formattedGender = 'Male';
    }

    // Generate 6-digit OTP
    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    
    // Save to DB
    await PhoneOTP.deleteMany({ phone: cleanPhone });
    await PhoneOTP.create({
      phone: cleanPhone,
      otp: otp,
      expiresAt: new Date(Date.now() + 10 * 60 * 1000)
    });

    // Send SMS
    await sendSMS(cleanPhone, otp);

    res.json({
      success: true,
      message: `OTP sent to mobile +91 ${cleanPhone}`,
      phone: cleanPhone,
      userExists: !!existingUser || !!matchingOrder,
      user: {
        name: resolvedName,
        gender: formattedGender,
        phone: cleanPhone,
        email: existingUser?.email || matchingOrder?.customerEmail || '',
                address: existingUser?.address || matchingOrder?.deliveryAddress || ''
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * Verify OTP for First-Time QR Activation
 */
export const verifyActivationOTP = async (req, res) => {
  try {
    const { phone, otp, token, qrFor } = req.body;
    const cleanPhone = (phone || '').trim().replace(/\D/g, '').slice(-10);
    const cleanOtp = (otp || '').trim();

    if (!cleanPhone || cleanPhone.length < 10) {
      return res.status(400).json({ success: false, message: 'Invalid mobile number' });
    }

    const validOtpRecord = await PhoneOTP.findOne({
      phone: cleanPhone,
      otp: cleanOtp,
      expiresAt: { $gt: new Date() }
    });

    if (!validOtpRecord) {
      return res.status(400).json({ success: false, message: 'Invalid or expired OTP code.' });
    }

    validOtpRecord.verified = true;
    await validOtpRecord.save();

    // If QR token is passed, validate whether this phone is eligible for this QR sticker
    let matchingOrder = null;
    if (token) {
      const qr = await QRCode.findOne({ publicToken: token });
      if (qr && ['GENERATED', 'IN STOCK', 'SOLD'].includes(qr.status)) {
        const expectedCategory = qr.qrFor || qrFor || 'Car';
        const isDigitalQR = qr.qrType === 'DIGITAL' || qr.batchId === 'STORE-DIGITAL';

        if (!isDigitalQR) {
          const findRes = await findEligiblePhysicalOrder(cleanPhone, expectedCategory);
          if (findRes.status !== 'MATCH') {
            return res.status(400).json({
              success: false,
              message: findRes.message || `❌ No pending physical order found for [${expectedCategory}] on activation mobile number +91 ${cleanPhone}.`
            });
          }
          matchingOrder = findRes.order;
        }
      }
    }

    const existingUser = await User.findOne({
      $or: [
        { phone: cleanPhone },
        { phone: `+91${cleanPhone}` },
        { phone: `91${cleanPhone}` }
      ]
    });

    if (!matchingOrder) {
      const phonePattern = cleanPhone.length >= 8 ? cleanPhone.slice(-8) : cleanPhone;
      matchingOrder = await Order.findOne({
        $or: [
          { customerPhone: cleanPhone },
          { customerPhone: { $regex: phonePattern } },
          { activationPhone: cleanPhone },
          { activationPhone: { $regex: phonePattern } },
          { activationPhones: cleanPhone },
          { activationPhones: { $regex: phonePattern } }
        ]
      }).sort({ createdAt: -1 });
    }

    const resolvedName = existingUser?.name || matchingOrder?.customerName || '';
    const rawGender = existingUser?.gender || matchingOrder?.customerGender || matchingOrder?.gender || 'Male';
    let formattedGender = 'Male';
    if (rawGender) {
      const lower = rawGender.toString().toLowerCase();
      if (lower.startsWith('fem')) formattedGender = 'Female';
      else if (lower.startsWith('oth')) formattedGender = 'Other';
      else formattedGender = 'Male';
    }

    res.json({
      success: true,
      verified: true,
      phone: cleanPhone,
      userExists: !!existingUser || !!matchingOrder,
      user: {
        name: resolvedName,
        gender: formattedGender,
        phone: cleanPhone,
        email: existingUser?.email || matchingOrder?.customerEmail || '',
                address: existingUser?.address || matchingOrder?.deliveryAddress || ''
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const getLandingPageData = async (req, res) => {
  try {
    const [
      activeProducts,
      scanReasons,
      totalTagsSold,
      totalActiveQRs,
      totalVehicles,
      totalUsers,
      systemSettings
    ] = await Promise.all([
      Product.find({ isDeleted: { $ne: true } }).sort({ sortOrder: 1, createdAt: -1 }),
      ScanReason.find({ isActive: { $ne: false } }).sort({ priority: 1, order: 1 }),
      QRCode.countDocuments({ status: { $in: ['ACTIVE', 'SOLD'] } }),
      QRCode.countDocuments({ status: 'ACTIVE' }),
      Vehicle.countDocuments(),
      User.countDocuments({ role: 'USER' }),
      SystemSetting.find()
    ]);

    const settingsMap = {};
    systemSettings.forEach(s => {
      settingsMap[s.key] = s.value;
    });

    res.json({
      success: true,
      products: activeProducts,
      scanReasons,
      stats: {
        totalTagsSold: totalTagsSold > 50 ? `${totalTagsSold.toLocaleString()}+` : '50,000+',
        totalActiveDrivers: (totalActiveQRs || totalVehicles || totalUsers) > 20 ? `${(totalActiveQRs || totalVehicles || totalUsers).toLocaleString()}+` : '20,000+',
        positiveRating: '99.5%',
        support: '24/7'
      },
      company: {
        supportEmail: systemSettings[0]?.supportEmail || 'support@safedrivetag.in',
        supportPhone: systemSettings[0]?.supportPhone || '+91 98765 43210',
        address: 'Lucknow, Uttar Pradesh, India',
        companyName: 'SafeDrive-Tag'
      },
      features: {
        isCODEnabled: systemSettings[0]?.isCODEnabled !== false
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const subscribeNewsletter = async (req, res) => {
  try {
    const { email } = req.body;
    if (!email || !email.includes('@')) {
      return res.status(400).json({ success: false, message: 'Please provide a valid email address' });
    }

    const cleanEmail = email.trim().toLowerCase();
    const existing = await Newsletter.findOne({ email: cleanEmail });
    if (!existing) {
      const ipAddress = req.headers['x-forwarded-for'] || req.socket.remoteAddress || '';
      const userAgent = req.headers['user-agent'] || '';
      await Newsletter.create({
        email: cleanEmail,
        ipAddress,
        userAgent
      });
    }

    res.json({
      success: true,
      message: 'Thank you for subscribing to SafeDrive-Tag updates!'
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const submitContactInquiry = async (req, res) => {
  try {
    const { name, email, phone, subject, message } = req.body;

    if (!name || name.trim().length < 2) {
      return res.status(400).json({ success: false, message: 'Please enter your name' });
    }

    const cleanPhone = (phone || '').trim().replace(/\D/g, '').slice(-10);
    if (!cleanPhone || cleanPhone.length < 10) {
      return res.status(400).json({ success: false, message: 'Please enter a valid 10-digit mobile number' });
    }

    if (!message || message.trim().length < 2) {
      return res.status(400).json({ success: false, message: 'Please enter your message or query' });
    }

    const ipAddress = req.headers['x-forwarded-for'] || req.socket.remoteAddress || '';
    const userAgent = req.headers['user-agent'] || '';

    const inquiry = await ContactInquiry.create({
      name: name.trim(),
      phone: cleanPhone,
      email: email ? email.trim().toLowerCase() : '',
      subject: (subject || 'Contact Page Inquiry').trim(),
      message: message.trim(),
      status: 'UNREAD',
      isRead: false,
      ipAddress,
      userAgent
    });

    res.json({
      success: true,
      message: 'Your inquiry has been submitted successfully! Our support team will get in touch with you shortly.',
      inquiryId: inquiry._id
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};
