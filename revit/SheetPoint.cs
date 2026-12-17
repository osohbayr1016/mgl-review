using System;

namespace MglReviewBridge
{
    internal static class SheetPoint
    {
        // PDF coordinates are millionths of the displayed sheet, from the upper left.
        internal static bool Map(double left, double bottom, double right, double top,
            int x, int y, int aspect, out double u, out double v)
        {
            double w = right - left, h = top - bottom;
            u = left + w * (x / 1000000d);
            v = top - h * (y / 1000000d);
            return w > 0 && h > 0 && x >= 0 && x <= 1000000 && y >= 0 && y <= 1000000 &&
                Math.Abs(w / h * 100000 / aspect - 1) <= 0.025;
        }
    }
}
