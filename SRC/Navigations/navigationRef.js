import { createNavigationContainerRef } from '@react-navigation/native';

/** Lets code outside the screens (e.g. notification alerts) open a screen. */
export const navigationRef = createNavigationContainerRef();

export function navigateTo(screen, params) {
  if (!screen || !navigationRef.isReady()) return false;
  const names = navigationRef.getRootState()?.routeNames || [];
  if (names.length && !names.includes(screen)) return false;
  navigationRef.navigate(screen, params);
  return true;
}
