export function campaignTransportWarning(type: string, provider: string): string | null {
  if (type === 'MARKETING' && provider !== 'CLOUD_API') {
    return 'Marketing broadcasts require the official WhatsApp Cloud API. QR-linked WhatsApp Web accounts cannot be used for bulk marketing.';
  }
  return null;
}
