-- Default operating hours shared by fresh installations and demo fixtures.
INSERT INTO khung_gio(ma_khung_gio, gio_bat_dau, gio_ket_thuc, la_gio_diem) VALUES
('KG01', '06:00', '08:00', FALSE),
('KG02', '08:00', '10:00', FALSE),
('KG03', '10:00', '12:00', FALSE),
('KG04', '14:00', '16:00', FALSE),
('KG05', '16:00', '18:00', TRUE),
('KG06', '18:00', '20:00', TRUE),
('KG07', '20:00', '22:00', TRUE);
