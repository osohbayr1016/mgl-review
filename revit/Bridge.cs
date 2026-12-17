using System;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Autodesk.Revit.DB;
using Autodesk.Revit.UI;

namespace MglReviewBridge
{
    public sealed class Bridge : IExternalApplication, IExternalEventHandler
    {
        private Endpoint endpoint;
        private ExternalEvent signal;
        private Request pending;
        private readonly SyncSession sync = new SyncSession();
        internal static Bridge Instance;
        private SyncWindow window;

        private sealed class Request
        {
            internal string Command;
            internal readonly TaskCompletionSource<string> Reply =
                new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
        }

        public Result OnStartup(UIControlledApplication app)
        {
            try
            {
                signal = ExternalEvent.Create(this);
                int year = int.Parse(app.ControlledApplication.VersionNumber);
                endpoint = new Endpoint(47800 + year % 100, Dispatch,
                    Environment.GetEnvironmentVariable("MGL_REVIEW_LOCAL_BRIDGE") == "1", sync);
                var panel = app.CreateRibbonPanel("MGL Review");
                panel.AddItem(new PushButtonData("MglSmartSync", "Smart Sync",
                    typeof(Bridge).Assembly.Location, typeof(ShowSync).FullName));
                Instance = this;
                app.Idling += OnIdle;
                app.ControlledApplication.DocumentChanged += OnChanged;
                return Result.Succeeded;
            }
            catch (Exception error)
            {
                endpoint?.Dispose();
                signal?.Dispose();
                TaskDialog.Show("MGL Review", "Revit Live Bridge could not start. " + error.Message);
                return Result.Failed;
            }
        }

        public Result OnShutdown(UIControlledApplication app)
        {
            app.Idling -= OnIdle;
            app.ControlledApplication.DocumentChanged -= OnChanged;
            window?.Close();
            Instance = null;
            endpoint?.Dispose();
            Interlocked.Exchange(ref pending, null)?.Reply.TrySetResult("busy");
            signal?.Dispose();
            return Result.Succeeded;
        }

        internal void Show(UIApplication app)
        {
            if (window == null)
            {
                window = new SyncWindow(sync, app);
                window.Closed += (_, __) => { sync.Reset(false); window = null; };
                window.Show();
            }
            if (window.WindowState == System.Windows.WindowState.Minimized)
                window.WindowState = System.Windows.WindowState.Normal;
            window.Activate();
        }

        private void OnIdle(object sender, Autodesk.Revit.UI.Events.IdlingEventArgs args)
        {
            if (window != null && sender is UIApplication ui) window.Update(ui);
        }
        private void OnChanged(object sender, Autodesk.Revit.DB.Events.DocumentChangedEventArgs args)
        {
            if (window != null) window.Dirty = true;
        }

        private async Task<string> Dispatch(string command)
        {
            var request = new Request { Command = command };
            if (Interlocked.CompareExchange(ref pending, request, null) != null) return "busy";
            try
            {
                if (signal.Raise() != ExternalEventRequest.Accepted) return "busy";
                var reply = request.Reply.Task;
                if (await Task.WhenAny(reply, Task.Delay(6000)).ConfigureAwait(false) != reply)
                    return "busy";
                return await reply.ConfigureAwait(false);
            }
            catch (Exception) { return "busy"; }
            finally { Interlocked.CompareExchange(ref pending, null, request); }
        }

        public string GetName() => "MGL Review – Revit Live Bridge";

        public void Execute(UIApplication app)
        {
            // Expired requests are removed by Dispatch and must never run later.
            var request = Interlocked.Exchange(ref pending, null);
            if (request == null) return;
            try { request.Reply.TrySetResult(Navigate(app, request.Command)); }
            catch (Exception) { request.Reply.TrySetResult("unavailable"); }
        }

        internal static string ModelKey(Document doc)
        {
            string identity;
            if (doc.IsModelInCloud) identity = "cloud|" + doc.GetCloudModelPath().GetModelGUID();
            else if (doc.IsWorkshared)
            {
                var central = doc.GetWorksharingCentralModelPath();
                if (central == null) return null;
                identity = "central|" + ModelPathUtils.ConvertModelPathToUserVisiblePath(central).ToUpperInvariant();
            }
            else
            {
                if (string.IsNullOrEmpty(doc.PathName)) return null;
#if REVIT2021
                identity = "file|" + doc.ProjectInformation.UniqueId;
#else
                identity = "file|" + doc.CreationGUID;
#endif
                identity += "|" + System.IO.Path.GetFileName(doc.PathName).ToUpperInvariant();
            }
            using (var sha = SHA256.Create())
                return BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(identity))).Replace("-", "").ToLowerInvariant();
        }

        private static bool Visible(Document doc, View view, Element element)
        {
            if (view == null || view.IsTemplate || element == null || element is View || element is ElementType ||
                !FilteredElementCollector.IsViewValidForElementIteration(doc, view.Id) || element.IsHidden(view))
                return false;
            using (var collector = new FilteredElementCollector(doc, view.Id))
            using (var filter = new ElementIdSetFilter(new[] { element.Id }))
                return collector.WherePasses(filter).FirstElement() != null;
        }

        internal static string Navigate(UIApplication app, string command, bool capture = false)
        {
            var ui = app.ActiveUIDocument;
            if (ui == null || ui.Document.IsFamilyDocument) return "no-model";
            var doc = ui.Document;
            var model = ModelKey(doc);
            if (model == null) return "no-model";
            if (command == "model") return model;
            if (command == "sheets") return SheetPicker.List(ui, model);
            if (command == "selection")
            {
                var ids = ui.Selection.GetElementIds();
                if (ids.Count != 1) return "select-one";
                var selected = doc.GetElement(ids.First());
                if (!Visible(doc, ui.ActiveView, selected)) return "hidden";
                var target = model + "|" + ui.ActiveView.UniqueId.ToLowerInvariant() + "|" + selected.UniqueId.ToLowerInvariant();
                return Endpoint.Valid("open|" + target) ? target : "unavailable";
            }
            var parts = command.Split('|');
            if (model != parts[1]) return "wrong-model";
            var view = doc.GetElement(parts[2]) as View;
            if (view == null || view.IsTemplate) return "missing-view";
            if (parts[0] == "locate")
                return view is ViewSheet sheet ? SheetPicker.Find(doc, sheet, parts) : "missing";
            if (parts[0] == "view")
            {
                if (!(view is ViewSheet) && !FilteredElementCollector.IsViewValidForElementIteration(doc, view.Id))
                    return "unavailable";
                if (!ui.ActiveView.Id.Equals(view.Id)) ui.ActiveView = view;
                if (!ui.ActiveView.Id.Equals(view.Id)) return "unavailable";
                Focus(app);
                return "opened";
            }
            var element = doc.GetElement(parts[3]);
            if (element == null) return "missing-element";
            if (!Visible(doc, view, element)) return "hidden";
            if (capture && (!ui.ActiveView.Id.Equals(view.Id) || ui.Selection.GetElementIds().Count != 1 ||
                !ui.Selection.GetElementIds().Contains(element.Id))) return "select-target";
            if (!ui.ActiveView.Id.Equals(view.Id)) ui.ActiveView = view;
            if (!ui.ActiveView.Id.Equals(view.Id)) return "unavailable";
            ui.Selection.SetElementIds(new[] { element.Id });
            if (!ui.Selection.GetElementIds().Contains(element.Id)) return "unavailable";
            // Zoom only in the saved view. ShowElements may choose a different view.
            var window = ui.GetOpenUIViews().FirstOrDefault(v => v.ViewId.Equals(view.Id));
            var box = element.get_BoundingBox(view);
            if (window != null && box != null && !(view is View3D stereo && stereo.IsPerspective))
            {
                var center = box.Transform.OfPoint((box.Min + box.Max) * 0.5);
                double radius = Math.Max(1, (box.Max - box.Min).GetLength() * 0.8);
                var delta = (view.RightDirection + view.UpDirection) * radius;
                window.ZoomAndCenterRectangle(center - delta, center + delta);
            }
            else if (capture) return "unavailable";
            if (capture)
            {
                ui.RefreshActiveView();
                return "framed";
            }
            Focus(app);
            return "opened";
        }

        private static void Focus(UIApplication app)
        {
            var handle = app.MainWindowHandle;
            if (IsIconic(handle)) ShowWindowAsync(handle, 9);
            SetForegroundWindow(handle);
        }

        [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr handle);
        [DllImport("user32.dll")] private static extern bool ShowWindowAsync(IntPtr handle, int command);
        [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr handle);
    }
}
