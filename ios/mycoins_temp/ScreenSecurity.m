#import <React/RCTBridgeModule.h>
#import <React/RCTEventEmitter.h>
#import <UIKit/UIKit.h>

/**
 * iOS has no API that blocks screenshots, so while a screen that shows or
 * takes a secret is open (see src/utils/screen-security.ts) this module:
 *  - covers the app while the screen is being recorded or mirrored,
 *  - covers the app in the app switcher so its snapshot holds no secret,
 *  - tells JS when a screenshot was taken, so it can warn the user.
 */
@interface ScreenSecurity : RCTEventEmitter <RCTBridgeModule>
@end

@implementation ScreenSecurity {
  BOOL _secure;
  BOOL _hasListeners;
  UIWindow *_cover;
}

RCT_EXPORT_MODULE();

+ (BOOL)requiresMainQueueSetup
{
  return YES;
}

- (dispatch_queue_t)methodQueue
{
  return dispatch_get_main_queue();
}

- (NSArray<NSString *> *)supportedEvents
{
  return @[ @"screenshotTaken" ];
}

- (instancetype)init
{
  if (self = [super init]) {
    NSNotificationCenter *nc = NSNotificationCenter.defaultCenter;
    [nc addObserver:self
           selector:@selector(updateCover)
               name:UIScreenCapturedDidChangeNotification
             object:nil];
    [nc addObserver:self
           selector:@selector(updateCover)
               name:UIApplicationDidBecomeActiveNotification
             object:nil];
    [nc addObserver:self
           selector:@selector(willResignActive)
               name:UIApplicationWillResignActiveNotification
             object:nil];
    [nc addObserver:self
           selector:@selector(didTakeScreenshot)
               name:UIApplicationUserDidTakeScreenshotNotification
             object:nil];
  }
  return self;
}

- (void)dealloc
{
  [NSNotificationCenter.defaultCenter removeObserver:self];
}

- (void)invalidate
{
  [NSNotificationCenter.defaultCenter removeObserver:self];
  dispatch_async(dispatch_get_main_queue(), ^{
    [self setCovered:NO];
  });
  [super invalidate];
}

- (void)startObserving
{
  _hasListeners = YES;
}

- (void)stopObserving
{
  _hasListeners = NO;
}

RCT_EXPORT_METHOD(setSecure : (BOOL)secure resolve : (RCTPromiseResolveBlock)resolve reject : (RCTPromiseRejectBlock)reject)
{
  _secure = secure;
  if (UIApplication.sharedApplication.applicationState == UIApplicationStateActive) {
    [self updateCover];
  } else if (!secure) {
    [self setCovered:NO];
  }
  resolve(nil);
}

#pragma mark - Notifications

- (void)updateCover
{
  [self setCovered:_secure && [self isScreenCaptured]];
}

- (void)willResignActive
{
  if (_secure) {
    [self setCovered:YES];
  }
}

- (void)didTakeScreenshot
{
  if (_secure && _hasListeners) {
    [self sendEventWithName:@"screenshotTaken" body:nil];
  }
}

#pragma mark - Cover window

- (BOOL)isScreenCaptured
{
  for (UIScene *scene in UIApplication.sharedApplication.connectedScenes) {
    if ([scene isKindOfClass:UIWindowScene.class] && ((UIWindowScene *)scene).screen.isCaptured) {
      return YES;
    }
  }
  return NO;
}

- (UIWindowScene *)windowScene
{
  UIWindowScene *fallback = nil;
  for (UIScene *scene in UIApplication.sharedApplication.connectedScenes) {
    if (![scene isKindOfClass:UIWindowScene.class]) {
      continue;
    }
    if (scene.activationState == UISceneActivationStateForegroundActive) {
      return (UIWindowScene *)scene;
    }
    fallback = fallback ?: (UIWindowScene *)scene;
  }
  return fallback;
}

- (void)setCovered:(BOOL)covered
{
  if (!covered) {
    _cover.hidden = YES;
    _cover = nil;
    return;
  }
  if (_cover) {
    return;
  }
  UIWindowScene *scene = [self windowScene];
  if (!scene) {
    return;
  }
  UIWindow *cover = [[UIWindow alloc] initWithWindowScene:scene];
  cover.windowLevel = UIWindowLevelAlert + 1;
  UIViewController *vc = [UIViewController new];
  vc.view.backgroundColor = UIColor.systemBackgroundColor;
  cover.rootViewController = vc;
  cover.hidden = NO;
  _cover = cover;
}

@end
