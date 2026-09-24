import mongoose from 'mongoose';
import FAQ from './src/models/FAQ.js';

async function seedFaqs() {
  await mongoose.connect('mongodb://127.0.0.1:27017/safe-drive');
  
  await FAQ.deleteMany({});
  
  const sampleFaqs = [
    {
      question: "How does SafeDriveTag protect my privacy?",
      answer: "We use an advanced masked calling system. When someone scans your tag, they call our virtual number, which bridges the call to you without revealing your actual phone number.",
      isActive: true,
      showOnHome: true,
      order: 1
    },
    {
      question: "Do I need to install any mobile app?",
      answer: "No app installation is required! Anyone with a standard iOS or Android smartphone camera can scan your tag and contact you instantly.",
      isActive: true,
      showOnHome: true,
      order: 2
    },
    {
      question: "How fast is the delivery?",
      answer: "We offer Pan-India delivery. Your premium weather-proof tag will typically arrive at your doorstep within 3-5 working days.",
      isActive: true,
      showOnHome: true,
      order: 3
    }
  ];

  await FAQ.insertMany(sampleFaqs);
  console.log("Seeded FAQs!");
  process.exit(0);
}
seedFaqs();
