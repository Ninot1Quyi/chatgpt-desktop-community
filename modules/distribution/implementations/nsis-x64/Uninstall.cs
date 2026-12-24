using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Windows.Forms;
using Microsoft.VisualBasic.FileIO;
using Microsoft.Win32;

internal static class Uninstall {
  const string Product = "ChatGPT Desktop Community";
  const string Executable = Product + ".exe";
  const string Native = "Uninstall " + Executable;
  // electron-builder derives this per-user key from the product appId.
  const string AppKey = "663ea49f-c3cb-5049-bdd4-80eb2c308031";
  static readonly string Title = Text("Uninstall ", "卸载 ") + Product;
  static readonly string Keep = Text("Settings, archives and agent conversations will be kept.",
    "将保留设置、归档记录和各 Agent 的对话。");

  static string Text(string english, string chinese) {
    return CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "zh" ? chinese : english;
  }

  static bool Same(string a, string b) {
    return String.Equals(a, b, StringComparison.OrdinalIgnoreCase);
  }

  static bool Regular(string path) {
    return File.Exists(path) && (File.GetAttributes(path) & FileAttributes.ReparsePoint) == 0;
  }

  static bool IsCommunity(string folder) {
    if (String.IsNullOrEmpty(folder) || !Path.IsPathRooted(folder) || !Directory.Exists(folder)) return false;
    var directory = new DirectoryInfo(folder);
    if (directory.Parent == null || (directory.Attributes & FileAttributes.ReparsePoint) != 0) return false;
    string exe = Path.Combine(folder, Executable);
    return Regular(exe) && FileVersionInfo.GetVersionInfo(exe).ProductName == Product &&
      Regular(Path.Combine(folder, "resources", "app.asar")) &&
      (Regular(Path.Combine(folder, "resources", "community-providers.json")) ||
       Regular(Path.Combine(folder, "resources", "codex-runtime", "runtime-manifest.json")));
  }

  internal static bool IsPortable(string folder) {
    return IsCommunity(folder) && Same(new DirectoryInfo(folder).Name, Product) &&
      !File.Exists(Path.Combine(folder, Native)) &&
      !File.Exists(Path.Combine(folder, "resources", "app-update.yml")) &&
      new DriveInfo(Path.GetPathRoot(folder)).DriveType == DriveType.Fixed;
  }

  static string InstalledFolder() {
    string folder = Registry.GetValue(@"HKEY_CURRENT_USER\Software\" + AppKey, "InstallLocation", null) as string;
    if (!IsCommunity(folder)) return null;
    string path = Path.Combine(folder, Native);
    string command = Registry.GetValue(
      @"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Uninstall\" + AppKey,
      "UninstallString", null) as string;
    // Never execute a command line read from the registry.
    return !Same(path, Application.ExecutablePath) && Regular(path) &&
      Same(command, "\"" + path + "\" /currentuser") ? folder : null;
  }

  static string ChoosePortable() {
    using (var picker = new OpenFileDialog()) {
      picker.Title = Text("Choose the portable app", "选择便携版主程序");
      picker.Filter = Product + "|" + Executable;
      picker.FileName = Executable;
      picker.RestoreDirectory = true;
      if (picker.ShowDialog() != DialogResult.OK) return null;
      string folder = Path.GetDirectoryName(picker.FileName);
      if (Same(Path.GetFileName(picker.FileName), Executable) && IsPortable(folder)) return folder;
      throw new InvalidOperationException(Text(
        "Select the original portable folder on a local drive. For an installed copy, use Windows Settings > Apps.",
        "请选择本机磁盘上的原始便携版目录。安装版也可以从 Windows 设置中的应用列表卸载。"));
    }
  }

  static void CheckClosed(string folder) {
    foreach (var app in Process.GetProcessesByName(Product)) {
      using (app) {
        if (Same(app.MainModule.FileName, Path.Combine(folder, Executable))) {
          throw new InvalidOperationException(Text("Quit the app, including its tray icon, and try again.",
            "请先从系统托盘完全退出应用，然后重试。"));
        }
      }
    }
  }

  [STAThread]
  static int Main() {
    Application.EnableVisualStyles();
    try {
      string folder = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, Product);
      if (!IsPortable(folder)) {
        bool portableOnly = Same(Path.GetFileName(Application.ExecutablePath), "Uninstall " + Product + " Portable.exe");
        string installed = portableOnly ? null : InstalledFolder();
        if (installed != null) {
          var choice = MessageBox.Show(Text("Uninstall the installed copy?", "卸载安装版？") +
            "\n\n" + installed + "\n\n" + Keep + "\n" +
            Text("Choose No to select a portable copy.", "点击“否”可选择便携版。"),
            Title, MessageBoxButtons.YesNoCancel, MessageBoxIcon.Question, MessageBoxDefaultButton.Button3);
          if (choice == DialogResult.Cancel) return 0;
          if (choice == DialogResult.Yes) {
            CheckClosed(installed);
            if (!Same(installed, InstalledFolder())) throw new IOException(installed);
            Process.Start(new ProcessStartInfo(Path.Combine(installed, Native), "/currentuser") {
              UseShellExecute = false,
            });
            return 0;
          }
        }
        folder = ChoosePortable();
        if (folder == null) return 0;
      }
      var confirm = MessageBox.Show(Text("Move this entire portable folder to the Recycle Bin?",
        "将以下整个便携版文件夹移到回收站？") + "\n\n" + folder + "\n\n" +
        Text("Move any personal files out of this folder first.", "请先移出存放在此目录内的个人文件。") +
        "\n" + Keep, Title, MessageBoxButtons.OKCancel, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2);
      if (confirm != DialogResult.OK) return 0;
      CheckClosed(folder);
      if (!IsPortable(folder)) throw new IOException(folder);
      FileSystem.DeleteDirectory(folder, UIOption.AllDialogs, RecycleOption.SendToRecycleBin,
        UICancelOption.ThrowException);
      return 0;
    } catch (OperationCanceledException) {
      return 0;
    } catch (Exception error) {
      MessageBox.Show(error.Message, Title, MessageBoxButtons.OK, MessageBoxIcon.Error);
      return 1;
    }
  }
}
