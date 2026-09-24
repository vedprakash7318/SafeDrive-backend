import mongoose from 'mongoose';
import SystemSetting from './src/models/SystemSetting.js';

async function fix() {
  await mongoose.connect('mongodb://127.0.0.1:27017/safe-drive');
  const settings = await SystemSetting.findOne();
  if (settings && settings.homepagePricing) {
    settings.homepagePricing.forEach(card => {
      if (card.features && card.features.length === 1) {
        let str = card.features[0];
        str = str.replace(/ 100% Privacy/g, '\n100% Privacy');
        str = str.replace(/ Instant /g, '\nInstant ');
        str = str.replace(/ Lifetime/g, '\nLifetime');
        str = str.replace(/ High-res/g, '\nHigh-res');
        card.features = str.split('\n').map(s => s.trim()).filter(s => s !== '');
      }
    });
    await settings.save();
    console.log("Fixed features!");
  } else {
    console.log("No homepagePricing found.");
  }
  process.exit(0);
}
fix();
