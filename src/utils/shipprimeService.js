import axios from 'axios';
import SystemSetting from '../models/SystemSetting.js';

const SHIPPRIME_BASE_URL = 'https://api.shipprime.live';

/**
 * Creates a forward shipment AWB on ShipPrime.
 * @param {Object} order - The SafeDrive order document
 * @returns {Promise<Object>} - Contains awb, courier, labelUrl, status
 */
export const createForwardShipment = async (order) => {
  const isPartner = !!order.partnerName;
  const name = isPartner ? order.partnerName : order.customerName;
  const phone = isPartner ? order.partnerPhone : order.customerPhone;
  const email = isPartner ? (order.partnerEmail || 'noreply@safedrive.in') : (order.customerEmail || 'noreply@safedrive.in');

  // ShipPrime test mode block removed as requested by the user

  const token = process.env.SHIPPRIME_API_KEY;
  if (!token) {
    throw new Error('SHIPPRIME_API_KEY is not defined in environment variables.');
  }

  const actualAmount = order.grandTotal || order.amount || 0;

  // Fetch ShipPrime Settings
  const settings = await SystemSetting.findOne() || {};
  const pickupAddress = {
    name: settings.shipprimePickupName || 'SafeDrive HQ',
    address1: settings.shipprimePickupAddress1 || 'SafeDrive Headquarters',
    city: settings.shipprimePickupCity || 'Delhi',
    state: settings.shipprimePickupState || 'Delhi',
    country: settings.shipprimePickupCountry || 'India',
    pincode: settings.shipprimePickupPincode || '110001',
    phone: settings.shipprimePickupPhone || '9876543210'
  };

  // Ensure 10-digit phone
  const cleanPhone = phone.replace(/\\D/g, '').slice(-10).padStart(10, '0');

  // Construct payload from order details
  const payload = {
    clientReferenceId: order.orderNumber || order._id.toString(),
    paymentMethod: order.paymentMethod === 'COD' ? 'COD' : 'PREPAID',
    weightGrams: 200,
    declaredValue: actualAmount > 0 ? actualAmount : 299,
    items: [
      {
        name: order.productName || 'SafeDrive Physical Kit',
        sku: 'SD-PHY-KIT',
        quantity: order.quantity || 1,
        price: order.unitPrice || actualAmount
      }
    ],
    pickupAddress: {
      name: pickupAddress.name,
      phone: pickupAddress.phone.replace(/\\D/g, '').slice(-10).padStart(10, '0'),
      address1: pickupAddress.address1,
      city: pickupAddress.city,
      state: pickupAddress.state,
      pincode: pickupAddress.pincode,
      country: 'India'
    },
    deliveryAddress: {
      name: name,
      phone: cleanPhone,
      address1: order.deliveryAddress,
      city: order.city || 'Delhi',
      state: order.state || 'Delhi',
      pincode: order.pincode || '110001',
      country: 'India'
    }
  };

  if (payload.paymentMethod === 'COD') {
    payload.collectibleAmount = actualAmount > 0 ? actualAmount : 299;
  }

  try {
    const response = await axios.post(`${SHIPPRIME_BASE_URL}/v1/forward`, payload, {
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json'
      }
    });

    // In a real scenario, ShipPrime might return 200 but have { status: 'SUCCESS' }
    if (response.data && response.data.status === 'SUCCESS') {
      return {
        success: true,
        awb: response.data.awb,
        courier: response.data.courier,
        labelUrl: response.data.labelUrl
      };
    } else {
      throw new Error(response.data?.message || 'Failed to generate AWB from ShipPrime.');
    }
  } catch (error) {
    console.error('ShipPrime API Error:', error.response?.data || error.message);
    throw new Error(`ShipPrime API Error: ${error.response?.data?.message || error.message}`);
  }
};

/**
 * Cancels a forward shipment on ShipPrime.
 */
export const cancelForwardShipment = async (awb) => {
  // ShipPrime test mode block removed
  const token = process.env.SHIPPRIME_API_KEY;
  if (!token) throw new Error('SHIPPRIME_API_KEY is not defined.');

  try {
    const response = await axios.post(`${SHIPPRIME_BASE_URL}/v1/forward/${awb}/cancel`, {}, {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    if (response.data && response.data.status === 'SUCCESS') {
      return { success: true, message: response.data.message };
    }
    throw new Error(response.data?.message || 'Failed to cancel AWB on ShipPrime.');
  } catch (error) {
    throw new Error(`ShipPrime API Error: ${error.response?.data?.message || error.message}`);
  }
};

/**
 * Creates a return (reverse pickup) shipment on ShipPrime.
 */
export const createReturnShipment = async (order) => {
  const isPartner = !!order.partnerName;
  const name = isPartner ? order.partnerName : order.customerName;
  const phone = isPartner ? order.partnerPhone : order.customerPhone;

  // ShipPrime test mode block removed
  
  const token = process.env.SHIPPRIME_API_KEY;
  if (!token) throw new Error('SHIPPRIME_API_KEY is not defined.');

  // Fetch ShipPrime Settings
  const settings = await SystemSetting.findOne() || {};
  const deliveryAddressReturn = {
    name: settings.shipprimeReturnName || 'SafeDrive HQ Return',
    address1: settings.shipprimePickupAddress1 || 'SafeDrive Headquarters',
    city: settings.shipprimePickupCity || 'Delhi',
    state: settings.shipprimePickupState || 'Delhi',
    country: settings.shipprimePickupCountry || 'India',
    pincode: settings.shipprimePickupPincode || '110001',
    phone: settings.shipprimePickupPhone || '9876543210'
  };

  // Ensure 10-digit phone
  const cleanPhone = phone.replace(/\\D/g, '').slice(-10).padStart(10, '0');

  const payload = {
    clientReferenceId: `RTN-${order.orderNumber || order._id.toString()}-${Date.now()}`,
    weightGrams: 200,
    declaredValue: order.amount > 0 ? order.amount : 299,
    items: [{
      name: order.productName || 'SafeDrive Physical Kit',
      sku: 'SD-PHY-KIT',
      quantity: order.quantity || 1,
      price: order.unitPrice || order.amount
    }],
    pickupAddress: {
      name: name,
      phone: cleanPhone,
      address1: order.deliveryAddress,
      city: order.city || 'Delhi',
      state: order.state || 'Delhi',
      pincode: order.pincode || '110001',
      country: 'India'
    },
    deliveryAddress: {
      name: deliveryAddressReturn.name,
      phone: deliveryAddressReturn.phone.replace(/\\D/g, '').slice(-10).padStart(10, '0'),
      address1: deliveryAddressReturn.address1,
      city: deliveryAddressReturn.city,
      state: deliveryAddressReturn.state,
      pincode: deliveryAddressReturn.pincode,
      country: 'India'
    }
  };

  try {
    const response = await axios.post(`${SHIPPRIME_BASE_URL}/v1/returns`, payload, {
      headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' }
    });
    if (response.data && response.data.status === 'SUCCESS') {
      return { success: true, awb: response.data.awb, courier: response.data.courier };
    }
    throw new Error(response.data?.message || 'Failed to create Return AWB.');
  } catch (error) {
    throw new Error(`ShipPrime API Error: ${error.response?.data?.message || error.message}`);
  }
};

/**
 * Cancels a return shipment on ShipPrime.
 */
export const cancelReturnShipment = async (awb) => {
  // ShipPrime test mode block removed
  const token = process.env.SHIPPRIME_API_KEY;
  if (!token) throw new Error('SHIPPRIME_API_KEY is not defined.');

  try {
    const response = await axios.post(`${SHIPPRIME_BASE_URL}/v1/returns/${awb}/cancel`, {}, {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    if (response.data && response.data.status === 'SUCCESS') {
      return { success: true, message: response.data.message };
    }
    throw new Error(response.data?.message || 'Failed to cancel Return AWB.');
  } catch (error) {
    throw new Error(`ShipPrime API Error: ${error.response?.data?.message || error.message}`);
  }
};



/**
 * Tracks forward shipments on ShipPrime.
 */
export const trackForwardShipments = async (awbList) => {
  if (!awbList || awbList.length === 0) return { success: true, results: [] };
  
  const token = process.env.SHIPPRIME_API_KEY;
  if (!token) throw new Error('SHIPPRIME_API_KEY is not defined.');

  try {
    const response = await axios.get(`${SHIPPRIME_BASE_URL}/v1/forward/track`, {
      params: { awbs: awbList.join(',') },
      headers: { 'Authorization': `Bearer ${token}` }
    });
    
    if (response.data && response.data.status === 'SUCCESS') {
      return { success: true, results: response.data.results };
    }
    return { success: false, results: [] };
  } catch (error) {
    console.error('ShipPrime Forward Tracking Error:', error.response?.data || error.message);
    return { success: false, results: [] };
  }
};

/**
 * Tracks return shipments on ShipPrime.
 */
export const trackReturnShipments = async (awbList) => {
  if (!awbList || awbList.length === 0) return { success: true, results: [] };
  
  const token = process.env.SHIPPRIME_API_KEY;
  if (!token) throw new Error('SHIPPRIME_API_KEY is not defined.');

  try {
    const response = await axios.get(`${SHIPPRIME_BASE_URL}/v1/returns/track`, {
      params: { awbs: awbList.join(',') },
      headers: { 'Authorization': `Bearer ${token}` }
    });
    
    if (response.data && response.data.status === 'SUCCESS') {
      return { success: true, results: response.data.results };
    }
    return { success: false, results: [] };
  } catch (error) {
    console.error('ShipPrime Return Tracking Error:', error.response?.data || error.message);
    return { success: false, results: [] };
  }
};

/**
 * Gets a delivery estimate (EDD) before creating a shipment.
 */
export const getDeliveryEstimate = async (pickupPincode, deliveryPincode) => {
  const token = process.env.SHIPPRIME_API_KEY;
  if (!token) throw new Error('SHIPPRIME_API_KEY is not defined.');

  try {
    const response = await axios.get(`${SHIPPRIME_BASE_URL}/v1/forward/edd`, {
      params: { pickupPincode, deliveryPincode },
      headers: { 'Authorization': `Bearer ${token}` }
    });
    return response.data;
  } catch (error) {
    console.error('ShipPrime EDD Error:', error.response?.data || error.message);
    throw new Error(`ShipPrime API Error: ${error.response?.data?.message || error.message}`);
  }
};

/**
 * Gets shipping rates before creating a shipment.
 */
export const getShippingRates = async (pickupPincode, deliveryPincode, weightGrams, paymentMethod = 'PREPAID', collectibleAmount = 0) => {
  const token = process.env.SHIPPRIME_API_KEY;
  if (!token) throw new Error('SHIPPRIME_API_KEY is not defined.');

  try {
    const params = { pickupPincode, deliveryPincode, weightGrams, paymentMethod };
    if (paymentMethod === 'COD') params.collectibleAmount = collectibleAmount;
    
    const response = await axios.get(`${SHIPPRIME_BASE_URL}/v1/forward/rates`, {
      params,
      headers: { 'Authorization': `Bearer ${token}` }
    });
    return response.data;
  } catch (error) {
    console.error('ShipPrime Rates Error:', error.response?.data || error.message);
    throw new Error(`ShipPrime API Error: ${error.response?.data?.message || error.message}`);
  }
};

/**
 * Gets wallet balance.
 */
export const getWalletBalance = async () => {
  const token = process.env.SHIPPRIME_API_KEY;
  if (!token) throw new Error('SHIPPRIME_API_KEY is not defined.');

  try {
    const response = await axios.get(`${SHIPPRIME_BASE_URL}/v1/forward/wallet`, {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    return response.data;
  } catch (error) {
    console.error('ShipPrime Wallet Error:', error.response?.data || error.message);
    throw new Error(`ShipPrime API Error: ${error.response?.data?.message || error.message}`);
  }
};
