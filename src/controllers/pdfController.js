import puppeteer from 'puppeteer';
import ejs from 'ejs';
import path from 'path';
import QRCodeModel from '../models/QRCode.js';
import QRType from '../models/QRType.js';
import QRCodeLib from 'qrcode';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const generatePDFBatch = async (req, res) => {
    try {
        const { groupName, paperSize, PUBLIC_SCAN_BASE = 'https://safedrivetag.com' } = req.body;
        
        if (!groupName) {
            return res.status(400).json({ success: false, message: 'Group Name is required' });
        }

        // 1. Fetch QR data from MongoDB for this group
        const qrs = await QRCodeModel.find({ batchId: groupName, qrType: { $ne: 'DIGITAL' } }).lean();
        
        if (!qrs || qrs.length === 0) {
            return res.status(404).json({ success: false, message: 'No physical QRs found for this group' });
        }

        // 2. Fetch QR Types to get the bgImage
        const qrTypes = await QRType.find().lean();
        
        // 3. Process QR data (generate data URLs for QR codes)
        const processedQRs = await Promise.all(qrs.map(async (qr) => {
            const typeInfo = qrTypes.find(t => t._id.toString() === qr.qrTypeId?.toString() || t.name === (qr.qrFor || qr.qrType));
            // Use absolute URL if possible, otherwise rely on a default. If it's a relative URL, we need to convert to absolute if Puppeteer is to fetch it.
            // Assuming typeInfo.templateImage is an absolute Cloudinary URL.
            const bgImage = typeInfo?.templateImage || 'https://admin.safedrivetag.com/card_bg.png';
            
            const scanUrl = `${PUBLIC_SCAN_BASE}/${qr.publicToken}`;
            
            // Generate QR code as Base64 Data URL using qrcode package
            const qrDataUrl = await QRCodeLib.toDataURL(scanUrl, {
                errorCorrectionLevel: 'H',
                margin: 0,
                width: 300,
                color: {
                    dark: '#000000',
                    light: '#00000000' // transparent background
                }
            });

            return {
                ...qr,
                bgImage,
                qrDataUrl
            };
        }));

        // 4. Paginate for 13x19 inch sheet (24 per page: 3 columns x 8 rows)
        const itemsPerPage = 24;
        const pages = [];
        for (let i = 0; i < processedQRs.length; i += itemsPerPage) {
            pages.push(processedQRs.slice(i, i + itemsPerPage));
        }

        // 5. Compile HTML template
        const templatePath = path.join(__dirname, '..', 'views', 'sticker-template.ejs');
        const htmlContent = await ejs.renderFile(templatePath, { pages, paperSize });

        // 6. Launch Puppeteer and generate PDF
        const browser = await puppeteer.launch({ 
            headless: 'new',
            args: ['--no-sandbox', '--disable-setuid-sandbox'] 
        });
        const page = await browser.newPage();
        
        // Load HTML content
        await page.setContent(htmlContent, { waitUntil: 'networkidle0' });
        
        // Generate PDF
        const pdfBuffer = await page.pdf({
            width: '13in',
            height: '19in',
            printBackground: true,
            margin: { top: '0', right: '0', bottom: '0', left: '0' }
        });
        
        await browser.close();

        // 7. Send PDF to frontend
        res.set({
            'Content-Type': 'application/pdf',
            'Content-Disposition': `attachment; filename="SafeDrive_Stickers_${groupName}.pdf"`,
            'Content-Length': pdfBuffer.length
        });
        res.status(200).send(pdfBuffer);
        
    } catch (error) {
        console.error('PDF Generation Error:', error);
        res.status(500).json({ success: false, message: 'PDF Generation Failed: ' + error.message });
    }
};
