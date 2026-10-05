import cron from 'node-cron';
import Order from '../models/Order.js';
import * as shipprimeService from '../utils/shipprimeService.js';

export const initShipprimeCron = () => {
  // Run every 2 hours
  cron.schedule('0 */2 * * *', async () => {
    console.log('Running ShipPrime Tracking Sync Cron Job...');
    try {
      // Find orders that are dispatched or returned
      const activeOrders = await Order.find({
        deliveryStatus: { $in: ['DISPATCHED', 'RETURNED'] },
        trackingNumber: { $exists: true, $ne: '' }
      });

      if (activeOrders.length === 0) {
        console.log('No active ShipPrime orders to track.');
        return;
      }

      const forwardOrders = activeOrders.filter(o => o.deliveryStatus === 'DISPATCHED');
      const returnOrders = activeOrders.filter(o => o.deliveryStatus === 'RETURNED');

      const processBatches = async (orders, trackFn) => {
        if (orders.length === 0) return;
        const awbToOrder = {};
        const awbList = orders.map(o => {
          awbToOrder[o.trackingNumber] = o;
          return o.trackingNumber;
        });

        const batchSize = 50;
        for (let i = 0; i < awbList.length; i += batchSize) {
          const batchAwbs = awbList.slice(i, i + batchSize);
          const trackRes = await trackFn(batchAwbs);
          
          if (trackRes.success && trackRes.results) {
            for (const result of trackRes.results) {
              const order = awbToOrder[result.awb];
              if (!order) continue;

              const spStatus = result.status?.toUpperCase() || result.currentStatus?.toUpperCase();
              
              let updated = false;
              if (spStatus === 'DELIVERED' && order.deliveryStatus !== 'DELIVERED') {
                order.deliveryStatus = 'DELIVERED';
                updated = true;
              } else if (spStatus === 'DELIVERED_TO_SELLER' && order.deliveryStatus !== 'DELIVERED_TO_SELLER') {
                order.deliveryStatus = 'DELIVERED_TO_SELLER';
                updated = true;
              } else if (spStatus === 'RTO' && order.deliveryStatus !== 'RETURNED') {
                order.deliveryStatus = 'RETURNED';
                updated = true;
              } else if (spStatus === 'CANCELLED' && order.deliveryStatus !== 'CANCELLED') {
                order.deliveryStatus = 'CANCELLED';
                updated = true;
              }

              if (updated) {
                await order.save();
                console.log(`Order ${order.orderNumber} status auto-updated to ${order.deliveryStatus}`);
              }
            }
          }
        }
      };

      await processBatches(forwardOrders, shipprimeService.trackForwardShipments);
      await processBatches(returnOrders, shipprimeService.trackReturnShipments);

      console.log('ShipPrime Tracking Sync completed successfully.');
    } catch (err) {
      console.error('ShipPrime Tracking Sync Failed:', err);
    }
  });
};
