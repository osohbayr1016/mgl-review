using System;
using System.IO;
using System.Linq;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Interop;
using Autodesk.Revit.Attributes;
using Autodesk.Revit.DB;
using Autodesk.Revit.UI;
using Button = System.Windows.Controls.Button;

namespace MglReviewBridge
{
    [Transaction(TransactionMode.ReadOnly)]
    public sealed class ShowSync : IExternalCommand
    {
        public Result Execute(ExternalCommandData command, ref string message, ElementSet elements)
        {
            Bridge.Instance.Show(command.Application);
            return Result.Succeeded;
        }
    }

    // All model access (including the capture) runs in a Revit API callback.
    internal sealed class SyncWindow : Window
    {
        private readonly SyncSession session;
        private readonly TextBlock heading = Text(16), hint = Text(13), status = Text(13);
        private readonly ListBox list = new ListBox { Margin = new Thickness(0, 8, 0, 8) };
        private readonly Button mine = MakeButton("Миний засвар"), matches = MakeButton("Сонгосон элемент");
        private readonly Button open = MakeButton("Элемент рүү"), pdf = MakeButton("PDF нээх");
        private readonly Button photo = MakeButton("Нотлох зураг авах");
        private readonly Button disconnect = MakeButton("Салгах");
        private readonly Button previous = MakeButton("Өмнөх"), more = MakeButton("Дараах");
        private readonly WrapPanel pager;
        private const int PageSize = 40;
        private int offset;
        private readonly StackPanel connected = new StackPanel();
        private Correction[] rows;
        private string model, selection, code;
        private bool bySelection;
        private DateTime next;
        private Action<UIApplication> pending;
        internal bool Dirty;

        private static TextBlock Text(int size) => new TextBlock {
            FontSize = size, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 3, 0, 4) };
        private static Button MakeButton(string label) => new Button {
            Content = label, Margin = new Thickness(0, 3, 6, 3), Padding = new Thickness(8, 5, 8, 5) };
        private static WrapPanel Group(params Button[] buttons)
        {
            var panel = new WrapPanel();
            foreach (var button in buttons) panel.Children.Add(button);
            return panel;
        }

        internal SyncWindow(SyncSession session, UIApplication app)
        {
            this.session = session;
            Title = "MGL Review · Smart Sync";
            Width = 420; Height = 560; MinWidth = 330; MinHeight = 370;
            new WindowInteropHelper(this).Owner = app.MainWindowHandle;
            WindowStartupLocation = WindowStartupLocation.CenterOwner;
            var root = new DockPanel { Margin = new Thickness(14) };
            Content = root;
            heading.FontWeight = FontWeights.SemiBold;
            var header = new StackPanel();
            header.Children.Add(heading);
            header.Children.Add(hint);
            header.Children.Add(connected);
            connected.Children.Add(Group(mine, matches));
            var footer = new StackPanel();
            pager = Group(previous, more);
            footer.Children.Add(pager);
            footer.Children.Add(Group(open, pdf, photo, disconnect));
            footer.Children.Add(status);
            DockPanel.SetDock(header, Dock.Top); DockPanel.SetDock(footer, Dock.Bottom);
            root.Children.Add(header); root.Children.Add(footer); root.Children.Add(list);
            ScrollViewer.SetHorizontalScrollBarVisibility(list, ScrollBarVisibility.Disabled);
            list.SelectionChanged += (_, __) => Controls();
            mine.Click += (_, __) => { bySelection = false; offset = 0; Dirty = true; };
            matches.Click += (_, __) => { bySelection = true; offset = 0; Dirty = true; };
            previous.Click += (_, __) => { offset = Math.Max(0, offset - PageSize); Dirty = true; };
            more.Click += (_, __) => { offset += PageSize; Dirty = true; };
            open.Click += (_, __) => Request(false);
            photo.Click += (_, __) => Request(true);
            pdf.Click += (_, __) =>
            {
                if (Selected != null) status.Text = session.Queue(Selected) ?
                    "Холбосон Review табыг харна уу." : "Түр хүлээгээд дахин оролдоно уу.";
            };
            disconnect.Click += (_, __) => { session.Reset(true); Clear(); };
            session.Reset(true);
            Clear();
        }
        private Correction Selected => (list.SelectedItem as ListBoxItem)?.Tag as Correction;
        private void Controls()
        {
            var row = Selected;
            pdf.IsEnabled = row != null;
            open.IsEnabled = row?.Model != null && row.Model == model;
            photo.IsEnabled = open.IsEnabled && row.CanCapture;
        }
        private void Clear()
        {
            pending = null; rows = null; selection = null; offset = 0; bySelection = false;
            status.Text = ""; list.Items.Clear();
            pager.Visibility = connected.Visibility = disconnect.Visibility = System.Windows.Visibility.Collapsed;
            code = session.Read().Code;
            heading.Text = code == null ? "Засваруудыг татаж байна…" : "Холбох код   " + code;
            hint.Text = "Review → My work → Smart Sync хэсэгт Revit-ийн он болон кодыг оруулна уу. Холбосон табыг нээлттэй байлгана уу.";
            Controls();
        }
        private static string Describe(string result)
        {
            switch (result)
            {
                case "opened": return "Элементийг сонголоо.";
                case "wrong-model": return "Холбосон загварыг идэвхжүүлнэ үү.";
                case "missing-element": return "Элемент олдсонгүй. Устсан бол дахин холбоно уу.";
                case "missing-view": return "Холбосон харагдац олдсонгүй.";
                case "hidden": return "Элемент энэ харагдацад далд байна.";
                case "select-target": return "Эхлээд «Элемент рүү» дарж тухайн хэсгийг нээнэ үү.";
                default: return "Харагдацыг шалгаад дахин оролдоно уу.";
            }
        }
        private void Request(bool capture)
        {
            var row = Selected;
            if (pending != null || row?.Model == null || (capture && !row.CanCapture)) return;
            pending = app =>
            {
                if (!rows.Contains(row)) { status.Text = "Засвар шинэчлэгдсэн байна. Дахин сонгоно уу."; return; }
                var result = Bridge.Navigate(app, "open|" + row.Target, capture);
                if (result != "framed") { status.Text = Describe(result); return; }
                var png = Export(app.ActiveUIDocument.Document);
                status.Text = session.Queue(row, png) ? "Review таб дээр зургаа шалгаад хавсаргана уу." :
                    "Зураг дамжсангүй. Холболтоо шалгана уу.";
            };
        }

        private static string Export(Document doc)
        {
            var folder = Path.Combine(Path.GetTempPath(), "MglReview-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(folder);
            try
            {
                using (var options = new ImageExportOptions {
                    FilePath = Path.Combine(folder, "region"), ExportRange = ExportRange.VisibleRegionOfCurrentView,
                    ZoomType = ZoomFitType.FitToPage, PixelSize = 1600,
                    HLRandWFViewsFileType = ImageFileType.PNG, ShadowViewsFileType = ImageFileType.PNG })
                    doc.ExportImage(options);
                var file = Directory.GetFiles(folder, "*.png").Single();
                if (new FileInfo(file).Length > 8 * 1024 * 1024) throw new IOException();
                return Convert.ToBase64String(File.ReadAllBytes(file));
            }
            finally
            {
                foreach (var path in Directory.GetFiles(folder, "*.png")) File.Delete(path);
                Directory.Delete(folder);
            }
        }
        internal void Update(UIApplication app)
        {
            if (!Dirty && pending == null && DateTime.UtcNow < next) return;
            next = DateTime.UtcNow.AddMilliseconds(350);
            try
            {
                var state = session.Read();
                if (state.Rows == null)
                {
                    if (state.Code != code || rows != null) Clear();
                    return;
                }
                var ui = app.ActiveUIDocument;
                var doc = ui?.Document;
                var current = doc != null && !doc.IsFamilyDocument ? Bridge.ModelKey(doc) : null;
                var ids = current == null ? null : ui.Selection.GetElementIds();
                var element = ids?.Count == 1 ? doc.GetElement(ids.First())?.UniqueId.ToLowerInvariant() : null;
                if (rows != state.Rows || model != current || selection != element || Dirty)
                {
                    if (selection != element || current != model) { bySelection = element != null; offset = 0; }
                    model = current; selection = element; rows = state.Rows; Dirty = false;
                    Render(doc);
                }
                var run = pending;
                pending = null;
                run?.Invoke(app);
            }
            catch (Exception)
            {
                pending = null;
                status.Text = "Revit үйлдлийг гүйцэтгэж чадсангүй. Идэвхтэй загвар, харагдацаа шалгана уу.";
            }
        }

        private static string Label(string state)
        {
            switch (state)
            {
                case "approved": return "Баталсан";
                case "pending_approval": return "Хяналтад";
                case "revision_requested": return "Дахин засах";
                case "in_progress": return "Хийж байгаа";
                default: return "Шинэ";
            }
        }
        private string Warning(Document doc, Correction row)
        {
            if (row.Unlinked) return "⚠ Холбоосыг салгасан";
            if (row.Model == null) return "Холбоогүй";
            if (model == null || row.Model != model) return "Өөр загвар";
            if (doc.GetElement(row.Element) == null) return "⚠ Элемент олдсонгүй. Устсан эсэхийг шалгана уу.";
            if (!(doc.GetElement(row.View) is View view) || view.IsTemplate) return "⚠ Харагдац олдсонгүй";
            return "";
        }
        private void Render(Document doc)
        {
            connected.Visibility = disconnect.Visibility = System.Windows.Visibility.Visible;
            var last = Selected?.Id;
            list.Items.Clear();
            var mineRows = rows.Where(r => r.Assigned).ToList();
            var linked = rows.Where(r => r.Matches(model, selection)).ToList();
            mine.Content = "Миний засвар · " + mineRows.Count;
            matches.Content = "Сонгосон элемент · " + linked.Count;
            mine.IsEnabled = bySelection;
            matches.IsEnabled = !bySelection && selection != null;
            heading.Text = bySelection ? "Элементтэй холбоотой засварууд" : "Надад ирсэн засварууд";
            hint.Text = bySelection ? "Бүх харагдац болон PDF хувилбарын холбоос" :
                "Элемент сонговол түүнтэй холбоотой засварууд гарна.";
            // Limit WPF construction and Revit element lookups per idle callback.
            var shown = bySelection ? linked : mineRows;
            if (offset >= shown.Count) offset = 0;
            previous.IsEnabled = offset > 0;
            more.IsEnabled = offset + PageSize < shown.Count;
            pager.Visibility = shown.Count > PageSize ? System.Windows.Visibility.Visible : System.Windows.Visibility.Collapsed;
            if (shown.Count > PageSize) hint.Text += $"  {offset + 1}–{Math.Min(shown.Count, offset + PageSize)} / {shown.Count}";
            foreach (var row in shown.OrderBy(r => r.Title).ThenBy(r => r.Number).Skip(offset).Take(PageSize))
            {
                var text = Text(13);
                var warning = Warning(doc, row);
                text.Text = $"#{row.Number:D2}  {row.Title} · Хуудас {row.Page}\n{Label(row.Status)} · {row.Instruction}" +
                    (warning.Length == 0 ? "" : "\n" + warning);
                if (warning.StartsWith("⚠")) text.Foreground = System.Windows.Media.Brushes.DarkOrange;
                var item = new ListBoxItem { Tag = row, Content = text, HorizontalContentAlignment = HorizontalAlignment.Stretch };
                list.Items.Add(item);
                if (row.Id == last) list.SelectedItem = item;
            }
            if (list.Items.Count == 0) hint.Text = "Харуулах засвар алга.";
            else if (list.SelectedIndex < 0) list.SelectedIndex = 0;
            if (list.SelectedItem != null) list.ScrollIntoView(list.SelectedItem);
            Controls();
        }
    }
}
