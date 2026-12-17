using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Text;
using Autodesk.Revit.DB;
using Autodesk.Revit.UI;

namespace MglReviewBridge
{
    internal static class SheetPicker
    {
        private const double Margin = 1.5 / 304.8; // 1.5 mm on paper, in Revit feet
        private static string Label(string value) =>
            new string((value ?? "").Where(c => !char.IsControl(c) && c != '|').Take(160).ToArray());

        internal static string List(UIDocument ui, string model)
        {
            var output = new StringBuilder("sheets|" + model);
            var active = ui.ActiveView.Id;
            using (var collector = new FilteredElementCollector(ui.Document))
            {
                foreach (var sheet in collector.OfClass(typeof(ViewSheet)).Cast<ViewSheet>()
                    .Where(s => !s.IsPlaceholder && !s.IsTemplate).Take(5000))
                {
                    output.Append("\n").Append(sheet.UniqueId).Append("|").Append(Label(sheet.SheetNumber))
                        .Append("|").Append(Label(sheet.Name)).Append(sheet.Id.Equals(active) ? "|1" : "|0");
                }
            }
            return output.ToString();
        }

        internal static string Find(Document doc, ViewSheet sheet, string[] parts)
        {
            var timer = Stopwatch.StartNew();
            var bounds = sheet.Outline;
            if (!SheetPoint.Map(bounds.Min.U, bounds.Min.V, bounds.Max.U, bounds.Max.V,
                int.Parse(parts[3]), int.Parse(parts[4]), int.Parse(parts[5]), out var x, out var y))
                return "size-mismatch";
            var result = new StringBuilder("matches");
            int views = 0;
            foreach (var id in sheet.GetAllViewports())
            {
                if (timer.ElapsedMilliseconds > 3300 || views >= 8) break;
                var viewport = doc.GetElement(id) as Viewport;
                if (viewport == null) continue;
                var rect = viewport.GetBoxOutline();
                if (x < rect.MinimumPoint.X || x > rect.MaximumPoint.X ||
                    y < rect.MinimumPoint.Y || y > rect.MaximumPoint.Y) continue;
                var view = doc.GetElement(viewport.ViewId) as View;
                if (view == null || view.IsTemplate) continue;
                views++;
                result.Append("\nview|").Append(view.UniqueId).Append("|").Append(Label(view.Name));
                if (view is View3D stereo && stereo.IsPerspective) continue;
                try
                {
                    var projection = Projection(view, viewport);
                    if (projection != null) Candidates(doc, view, projection, x, y, timer, result);
                }
                catch (Autodesk.Revit.Exceptions.ApplicationException) { /* View-only navigation remains available. */ }
            }
            if (views == 0) Candidates(doc, sheet, Transform.Identity, x, y, timer, result);
            return result.ToString();
        }

        private static Transform Projection(View view, Viewport viewport)
        {
#if REVIT2021
            // Older APIs don't expose projection transforms. Estimate only for an
            // unrotated cropped orthographic view and always ask the user to pick.
            if (!view.CropBoxActive || viewport.Rotation != ViewportRotation.None || view.Scale < 1) return null;
            var crop = view.CropBox;
            var center = crop.Transform.OfPoint((crop.Min + crop.Max) * 0.5);
            var basis = Transform.Identity;
            basis.BasisX = view.RightDirection;
            basis.BasisY = view.UpDirection;
            basis.BasisZ = view.ViewDirection;
            return Transform.CreateTranslation(viewport.GetBoxCenter()).Multiply(basis.Inverse.ScaleBasis(1d / view.Scale)
                .Multiply(Transform.CreateTranslation(-center)));
#else
            if (!view.HasViewTransforms()) return null;
            var transforms = view.GetModelToProjectionTransforms();
            // A split crop requires choosing the right boundary. Never apply
            // the first region's transform to the other regions.
            if (transforms.Count != 1) return null;
            return viewport.GetProjectionToSheetTransform().Multiply(transforms[0].GetModelToProjectionTransform());
#endif
        }

        private static IEnumerable<XYZ> Corners(XYZ lo, XYZ hi)
        {
            for (int i = 0; i < 8; ++i)
                yield return new XYZ((i & 1) == 0 ? lo.X : hi.X,
                    (i & 2) == 0 ? lo.Y : hi.Y, (i & 4) == 0 ? lo.Z : hi.Z);
        }

        private static void Candidates(Document doc, View view, Transform transform,
            double x, double y, Stopwatch timer, StringBuilder result)
        {
            if (!FilteredElementCollector.IsViewValidForElementIteration(doc, view.Id)) return;
            // Use a narrow column through the view as a native quick filter, then
            // test projected corners in paper space. Boxes can overlap and contain
            // empty areas, so a hit is always offered as a candidate, never an ID.
            var inverse = transform.Inverse;
            var depth = inverse.BasisZ.Normalize() * 100000;
            var near = inverse.OfPoint(new XYZ(x, y, 0));
            using (var region = new Outline(near - depth, near - depth))
            {
                foreach (var point in Corners(new XYZ(x - Margin, y - Margin, 0), new XYZ(x + Margin, y + Margin, 0)))
                {
                    region.AddPoint(inverse.OfPoint(point) - depth);
                    region.AddPoint(inverse.OfPoint(point) + depth);
                }
                using (var quick = new BoundingBoxIntersectsFilter(region))
                using (var collector = new FilteredElementCollector(doc, view.Id))
                {
                    var hits = new List<Tuple<double, Element>>();
                    foreach (var e in collector.WhereElementIsNotElementType().WherePasses(quick).Take(3000))
                    {
                        if (timer.ElapsedMilliseconds > 3400) break;
                        if (e is Viewport || e.Category == null || e.IsHidden(view)) continue;
                        var box = e.get_BoundingBox(view);
                        if (box == null) continue;
                        var map = transform.Multiply(box.Transform);
                        var points = Corners(box.Min, box.Max).Select(p => map.OfPoint(p)).ToArray();
                        double left = points.Min(p => p.X), right = points.Max(p => p.X);
                        double low = points.Min(p => p.Y), high = points.Max(p => p.Y);
                        if (x < left - Margin || x > right + Margin || y < low - Margin || y > high + Margin) continue;
                        double distance = Math.Max(0, Math.Max(Math.Max(left - x, x - right), Math.Max(low - y, y - high)));
                        hits.Add(Tuple.Create((right - left + Margin) * (high - low + Margin) + distance, e));
                    }
                    foreach (var hit in hits.OrderBy(h => h.Item1).Take(12))
                    {
                        var e = hit.Item2;
                        result.Append("\nelement|").Append(view.UniqueId).Append("|").Append(e.UniqueId)
                            .Append("|").Append(Label(e.Category.Name + " · " + e.Name + " #" + e.Id));
                    }
                }
            }
        }
    }
}
