/**
 * Web chat attach. The menu buttons open the browser's file picker directly
 * inside the tap (required by iOS Safari); photos and PDFs can be multi-selected.
 */
import { Alert } from 'react-native';
import { openWebFilesInput } from './webFilePicker';

const IMAGES = 'image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif,.jpg,.jpeg,.png,.webp,.heic';
const PDFS = 'application/pdf,.pdf';

export function pickChatAttachments() {
  return new Promise((resolve) => {
    Alert.alert('Attach files', 'Send photos or PDFs (up to 6, 8 MB each)', [
      { text: 'Photos', onPress: () => openWebFilesInput({ accept: IMAGES }).then(resolve) },
      { text: 'Take a photo', onPress: () => openWebFilesInput({ accept: 'image/*', capture: 'environment', multiple: false }).then(resolve) },
      { text: 'PDF document', onPress: () => openWebFilesInput({ accept: PDFS }).then(resolve) },
      { text: 'Cancel', style: 'cancel', onPress: () => resolve([]) },
    ]);
  });
}

/** @deprecated Use pickChatAttachments */
export async function pickChatAttachment() {
  const list = await pickChatAttachments();
  return list[0] || null;
}
