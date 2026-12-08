import QRCode from 'qrcode';

/**
 * Renders a QRIS string directly into a crisp PNG Buffer for Telegram sendPhoto.
 */
export async function generateQrisPngBuffer(qrString: string): Promise<Buffer> {
  return QRCode.toBuffer(qrString, {
    type: 'png',
    width: 512,
    margin: 2,
    errorCorrectionLevel: 'M',
    color: {
      dark: '#111111',
      light: '#FFFFFF',
    },
  });
}
