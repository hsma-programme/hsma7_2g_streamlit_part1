import streamlit as st

grid = st.grid()
grid.metric(label="Attendances", value=2000, border=True)
grid.metric(label="Admissions", value=1700, border=True)
grid.metric(label="Adult admissions", value=1300, border=True)
grid.metric(label="Paediatric admissions", value=400, border=True)