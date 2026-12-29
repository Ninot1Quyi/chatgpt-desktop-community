#import <AppKit/AppKit.h>

static NSString *const product = @"ChatGPT Desktop Community";
static NSString *const identifier = @"com.ninot1quyi.chatgpt-desktop-community";

static NSString *text(NSString *english, NSString *chinese) {
  return [NSLocale.preferredLanguages.firstObject hasPrefix:@"zh"] ? chinese : english;
}

static BOOL isCommunity(NSURL *url) {
  if (!url.isFileURL || ![url.pathExtension isEqualToString:@"app"]) return NO;
  NSNumber *link = nil;
  if (![url getResourceValue:&link forKey:NSURLIsSymbolicLinkKey error:nil] || link.boolValue) return NO;
  NSURL *contents = [url URLByAppendingPathComponent:@"Contents"];
  NSDictionary *info = [NSDictionary dictionaryWithContentsOfURL:[contents URLByAppendingPathComponent:@"Info.plist"]];
  NSFileManager *files = NSFileManager.defaultManager;
  if (![info[@"CFBundleIdentifier"] isEqual:identifier]) return NO;
  NSString *executable = @COMMUNITY_NATIVE;
  if (![info[@"CommunityNativeHost"] isEqual:@YES]) return NO;
  return [info[@"CFBundleExecutable"] isEqual:executable] &&
    [files isExecutableFileAtPath:[contents.path stringByAppendingPathComponent:
      [@"MacOS" stringByAppendingPathComponent:executable]]];
}

static NSURL *chooseApp(void) {
  NSMutableArray *matches = [NSMutableArray array];
  for (NSURL *dir in [NSFileManager.defaultManager URLsForDirectory:NSApplicationDirectory
                                                        inDomains:NSLocalDomainMask | NSUserDomainMask]) {
    NSURL *candidate = [dir URLByAppendingPathComponent:[product stringByAppendingPathExtension:@"app"]];
    if (isCommunity(candidate)) [matches addObject:candidate];
  }
  if (matches.count == 1) return matches.firstObject;
  NSOpenPanel *panel = [NSOpenPanel openPanel];
  panel.message = text(@"Select ChatGPT Desktop Community.app to uninstall.",
                       @"请选择要卸载的 ChatGPT Desktop Community.app。");
  panel.directoryURL = [NSURL fileURLWithPath:@"/Applications" isDirectory:YES];
  panel.allowsMultipleSelection = NO;
  panel.resolvesAliases = NO;
  return [panel runModal] == NSModalResponseOK ? panel.URL : nil;
}

static BOOL showAlert(NSString *message, NSString *detail, BOOL confirm) {
  NSAlert *alert = [NSAlert new];
  alert.messageText = message;
  alert.informativeText = detail;
  [alert addButtonWithTitle:confirm ? text(@"Cancel", @"取消") : text(@"OK", @"好")];
  if (confirm) {
    [alert addButtonWithTitle:text(@"Move to Trash", @"移到废纸篓")];
    alert.buttons.firstObject.keyEquivalent = @"\r";
  }
  return [alert runModal] == NSAlertSecondButtonReturn;
}

static BOOL ready(NSURL *url) {
  if (!isCommunity(url)) {
    showAlert(text(@"Select a valid ChatGPT Desktop Community application.",
                   @"请选择有效的 ChatGPT Desktop Community 应用。"), url.path, NO);
    return NO;
  }
  if ([NSRunningApplication runningApplicationsWithBundleIdentifier:identifier].count) {
    showAlert(text(@"Quit ChatGPT Desktop Community before uninstalling.",
                   @"请先完全退出 ChatGPT Desktop Community，再运行卸载工具。"), url.path, NO);
    return NO;
  }
  return YES;
}

int main(void) {
  @autoreleasepool {
    [NSApplication sharedApplication];
    [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];
    [NSApp activateIgnoringOtherApps:YES];
    NSURL *url = chooseApp();
    if (!url || !ready(url)) return 0;
    NSString *note = text(@"Your settings, archives and agent conversations will be kept.",
                          @"将保留设置、归档记录和各 Agent 的对话。");
    if (!showAlert(text(@"Uninstall ChatGPT Desktop Community?", @"卸载 ChatGPT Desktop Community？"),
                   [NSString stringWithFormat:@"%@\n\n%@", url.path, note], YES)) return 0;
    if (!ready(url)) return 1;
    NSError *error = nil;
    if (![NSFileManager.defaultManager trashItemAtURL:url resultingItemURL:nil error:&error]) {
      showAlert(text(@"Could not move the app to the Trash.", @"无法将应用移到废纸篓。"),
                error.localizedDescription, NO);
      return 1;
    }
    showAlert(text(@"Moved the app to the Trash.", @"应用已移到废纸篓。"), note, NO);
  }
  return 0;
}
