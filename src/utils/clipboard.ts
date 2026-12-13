import Clipboard from '@react-native-clipboard/clipboard';

/**
 * Puts text on the clipboard and reads it back, writing once more if the phone kept the
 * old content (seen on HyperOS). False if the clipboard still doesn't hold the text.
 */
export async function copyText(text: string): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt++) {
    Clipboard.setString(text);
    try {
      if ((await Clipboard.getString()) === text) return true;
    } catch {
      // can't read it back: try again
    }
    await new Promise<void>(resolve => setTimeout(resolve, 150));
  }
  return false;
}
