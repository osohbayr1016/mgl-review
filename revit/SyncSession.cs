using System;
using System.Collections.Generic;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace MglReviewBridge
{
    internal sealed class Correction
    {
        internal string Id, Status, Title, Instruction, Model, View, Element;
        internal int Version, Page, Number;
        internal bool Mine, Unlinked;
        internal bool CanCapture => Mine && Model != null &&
            (Status == "open" || Status == "in_progress" || Status == "revision_requested");
        internal bool Matches(string model, string element) =>
            model != null && element != null && Model == model && Element == element;
        internal bool Assigned => Mine && Status != "approved";
        internal string Target => Model + "|" + View + "|" + Element;
        private static string Decode(string text, int max)
        {
            var value = new UTF8Encoding(false, true).GetString(Convert.FromBase64String(text));
            if (value.Length > max) throw new FormatException();
            return Regex.Replace(value, @"[\p{Cc}\p{Cf}]+", " ");
        }
        internal static Correction Parse(string line)
        {
            var p = line.Split('|');
            var row = new Correction();
            if (p.Length != 12 || !SyncSession.IsId(p[0]) ||
                !int.TryParse(p[1], out row.Version) || row.Version < 0 ||
                !int.TryParse(p[2], out row.Page) || row.Page < 1 ||
                !int.TryParse(p[3], out row.Number) || row.Number < 1 ||
                !Regex.IsMatch(p[4], @"\A(open|in_progress|revision_requested|pending_approval|approved)\z") ||
                !(p[5] == "1" || p[5] == "0") || !(p[6] == "1" || p[6] == "0"))
                throw new FormatException();
            row.Id = p[0]; row.Status = p[4]; row.Mine = p[5] == "1"; row.Unlinked = p[6] == "1";
            row.Title = Decode(p[7], 240); row.Instruction = Decode(p[8], 600);
            if (p[9] != "" || p[10] != "" || p[11] != "")
            {
                row.Model = p[9]; row.View = p[10]; row.Element = p[11];
                if (!Endpoint.Valid("open|" + row.Target) || row.View == row.Element || row.Unlinked)
                    throw new FormatException();
            }
            return row;
        }
    }

    // One browser tab per Revit process. No credentials or model paths.
    internal sealed class SyncSession
    {
        internal const int MaxBytes = 12 * 1024 * 1024;
        internal static bool IsId(string id) => Regex.IsMatch(id, @"\A[a-f0-9]{32}\z");
        private string code, key, outbound;
        private int attempts;
        private DateTime expiry;
        private Correction[] rows;
        private readonly object gate = new object();
        private readonly Func<DateTime> now;
        internal SyncSession(Func<DateTime> clock = null) { now = clock ?? (() => DateTime.UtcNow); }
        internal readonly struct State
        {
            internal readonly string Code;
            internal readonly Correction[] Rows;
            internal State(string code, Correction[] rows) { Code = code; Rows = rows; }
        }
        internal void Reset(bool enabled)
        {
            lock (gate)
            {
                key = code = outbound = null; rows = null; attempts = 0;
                if (!enabled) return;
                var bytes = new byte[4];
                using (var rng = RandomNumberGenerator.Create()) rng.GetBytes(bytes);
                code = (BitConverter.ToUInt32(bytes, 0) % 1000000).ToString("D6");
            }
        }
        internal State Read()
        {
            lock (gate)
            {
                if (key != null && now() >= expiry) Reset(true);
                return new State(code, rows);
            }
        }
        internal bool Queue(Correction row, string png = null)
        {
            lock (gate)
            {
                if (outbound != null || Read().Rows == null || !Array.Exists(rows, r =>
                    r.Id == row.Id && r.Version == row.Version && r.Target == row.Target &&
                    (png == null || r.CanCapture))) return false;
                outbound = png == null ? "pdf|" + row.Id : "photo|" + row.Id + "|" + row.Version + "|" + png;
                return true;
            }
        }
        internal string Exchange(string body)
        {
            var p = body.Split(new[] {'\n'}, 2);
            if (p[0].Length > 64) return "invalid";
            var head = p[0].Split('|');
            if (head.Length < 2 || !IsId(head[1])) return "invalid";
            lock (gate)
            {
                Read();
                if (head[0] == "pair" && head.Length == 3 && p.Length == 1)
                {
                    if (code == null) return "closed";
                    if (head[2] != code)
                    {
                        if (++attempts >= 5) Reset(true);
                        return "denied";
                    }
                    code = null; key = head[1]; expiry = now().AddSeconds(30);
                    return "paired";
                }
                if (key != head[1] || head.Length != 2) return "expired";
                if (p.Length == 1)
                {
                    if (head[0] == "end") { Reset(true); return "ended"; }
                    if (head[0] == "poll")
                    {
                        var message = outbound;
                        outbound = null;
                        return message ?? "idle";
                    }
                    if (head[0] == "renew" && rows != null)
                    {
                        expiry = now().AddSeconds(120);
                        return "synced";
                    }
                    return "invalid";
                }
                if (head[0] != "sync") return "invalid";
                var lines = p[1] == "" ? Array.Empty<string>() : p[1].Split(new[] {'\n'}, 5001);
                if (lines.Length > 5000) return "invalid";
                try
                {
                    var snapshot = new Correction[lines.Length];
                    var ids = new HashSet<string>();
                    for (int i = 0; i < lines.Length; ++i)
                    {
                        if (lines[i].Length > 3000) return "invalid";
                        snapshot[i] = Correction.Parse(lines[i]);
                        if (!ids.Add(snapshot[i].Id)) return "invalid";
                    }
                    rows = snapshot;
                    expiry = now().AddSeconds(120);
                    return "synced";
                }
                catch (Exception ex) when (ex is FormatException || ex is ArgumentException) { return "invalid"; }
            }
        }
    }
}
